import { GoogleGenAI } from '@google/genai';
import { getDB } from '../../config/db.js';
import { escapeRegex } from '../../utils/query.js';
import { sendError, sendSuccess } from '../../utils/response.js';
import { buildLocalizedFallback, parseMultilingualQuery } from './aiQueryParser.js';

let customGeminiClient = null;

export function setGeminiClient(client) {
  customGeminiClient = client;
}

function getGeminiClient() {
  if (customGeminiClient) return customGeminiClient;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.includes('replace_with')) return null;
  return new GoogleGenAI({ apiKey });
}

const INTERNAL_PROMPT_TOKEN_REGEX =
  /\b(?:APPROVED_LISTINGS|AVAILABLE_CATEGORIES|PARSED_HINTS|MATCH_TYPE|DETECTED_USER_LANGUAGE|MARKETPLACE_FAQ|DATABASE_FALLBACK|GEMINI_TIMEOUT|safeListingsContext)\b/i;

// Unexpected scripts for Kena-Becha's supported languages (Cyrillic, Greek, etc.)
const UNEXPECTED_SCRIPT_REGEX = /[\u0370-\u03FF\u0400-\u04FF\u0530-\u058F\u10A0-\u10FF]/;

// Detect single contiguous word tokens mixing Latin with Indic/Arabic letters (e.g. "अप्रoved")
// Exclude shared punctuation such as Devanagari/Bengali danda (। U+0964, ॥ U+0965) and Arabic punctuation (U+060C, U+061B, U+061F).
const LATIN_LETTER = '[\\u0041-\\u005A\\u0061-\\u007A]';
const BENGALI_LETTER = '[\\u0980-\\u09FF]';
const DEVANAGARI_LETTER = '[\\u0900-\\u0963\\u0966-\\u097F]';
const ARABIC_LETTER = '[\\u0620-\\u06FF]';

const INTRA_WORD_MIXED_SCRIPT_REGEX = new RegExp(
  [
    `${BENGALI_LETTER}${LATIN_LETTER}`,
    `${LATIN_LETTER}${BENGALI_LETTER}`,
    `${DEVANAGARI_LETTER}${LATIN_LETTER}`,
    `${LATIN_LETTER}${DEVANAGARI_LETTER}`,
    `${ARABIC_LETTER}${LATIN_LETTER}`,
    `${LATIN_LETTER}${ARABIC_LETTER}`,
    `${DEVANAGARI_LETTER}${ARABIC_LETTER}`,
    `${ARABIC_LETTER}${DEVANAGARI_LETTER}`,
    `${BENGALI_LETTER}${DEVANAGARI_LETTER}`,
    `${DEVANAGARI_LETTER}${BENGALI_LETTER}`,
  ].join('|')
);

export function hasInternalPromptLeak(text) {
  return INTERNAL_PROMPT_TOKEN_REGEX.test(String(text || ''));
}

export function hasMixedScriptCorruption(text) {
  const s = String(text || '');
  return UNEXPECTED_SCRIPT_REGEX.test(s) || INTRA_WORD_MIXED_SCRIPT_REGEX.test(s);
}

function cleanReplyFormatting(text) {
  return String(text || '')
    .replace(/(^|\n)[ \t]*\*[ \t]+/g, '$1• ')
    .trim();
}

export async function askShoppingAssistant(req, res, next) {
  try {
    const { message, history = [] } = req.body || {};
    if (!message || typeof message !== 'string' || !message.trim()) {
      return sendError(res, { statusCode: 400, message: 'Message is required.' });
    }
    if (message.trim().length > 1000) {
      return sendError(res, { statusCode: 400, message: 'Message must be 1000 characters or fewer.' });
    }

    const db = getDB();
    const parsed = parseMultilingualQuery(message, history);
    const { language, maxPrice, location, condition, keywords, wantsCheaper, faqIntent, greeting } = parsed;

    const categories = await db
      .collection('categories')
      .find({ isActive: true }, { projection: { name: 1, description: 1 } })
      .toArray();

    let matchingListings = [];
    let hadExactMatch = false;
    if (!greeting) {
      const listingFilter = { status: 'approved' };
      if (maxPrice !== null) {
        listingFilter.price = { $lte: maxPrice };
      }
      if (location) {
        listingFilter.location = new RegExp(escapeRegex(location), 'i');
      }
      if (condition && condition !== 'used') {
        // Treat casual "good" / "valo" / "bhalo" as "good or better" so like-new/new items still match
        listingFilter.condition =
          condition === 'good' ? { $in: ['new', 'like-new', 'good'] } : condition;
      }
      if (keywords.length > 0) {
        const KNOWN_BRANDS = new Set([
          'samsung', 'iphone', 'apple', 'canon', 'nikon', 'sony', 'hoco',
          'hp', 'dell', 'lenovo', 'asus', 'acer', 'macbook', 'xiaomi',
          'redmi', 'oneplus', 'pixel', 'realme', 'oppo', 'vivo',
        ]);
        const buildKeywordRegex = (kw) => {
          const escaped = escapeRegex(kw);
          if (kw === 'phone') {
            return new RegExp('\\b(?:smart)?phones?\\b|\\bmobile\\b', 'i');
          }
          if (kw === 'earphone') {
            return new RegExp('\\b(?:earphones?|headphones?|neckband|earbuds?|airpods|hoco)\\b', 'i');
          }
          if (/^[a-z0-9]+$/i.test(kw)) {
            return new RegExp(`\\b${escaped}s?\\b`, 'i');
          }
          return new RegExp(escaped, 'i');
        };

        const brandKws = keywords.filter((kw) => KNOWN_BRANDS.has(kw));
        const otherKws = keywords.filter((kw) => !KNOWN_BRANDS.has(kw));
        const conditions = [];

        if (brandKws.length > 0) {
          const brandRegex = new RegExp(brandKws.map((k) => buildKeywordRegex(k).source).join('|'), 'i');
          conditions.push({ $or: [{ title: brandRegex }, { description: brandRegex }] });
        }
        if (otherKws.length > 0) {
          // If a specific product category keyword (e.g., earphone/phone/camera/laptop) is present,
          // require it to match instead of OR-ing loose descriptor words like "wireless".
          const primaryProduct = otherKws.filter((k) =>
            ['phone', 'earphone', 'camera', 'laptop', 'tablet', 'watch', 'book', 'furniture', 'bag'].includes(k)
          );
          const effectiveOther = primaryProduct.length > 0 ? primaryProduct : otherKws;
          const otherRegex = new RegExp(effectiveOther.map((k) => buildKeywordRegex(k).source).join('|'), 'i');
          conditions.push({ $or: [{ title: otherRegex }, { description: otherRegex }] });
        }

        if (conditions.length === 1) {
          listingFilter.$or = conditions[0].$or;
        } else if (conditions.length > 1) {
          listingFilter.$and = conditions;
        }
      }

      const sortOrder = wantsCheaper
        ? { price: 1, views: -1 }
        : { isFeatured: -1, views: -1, createdAt: -1 };

      matchingListings = await db
        .collection('listings')
        .find(listingFilter, {
          projection: {
            title: 1,
            price: 1,
            condition: 1,
            location: 1,
            categoryId: 1,
            description: 1,
          },
        })
        .sort(sortOrder)
        .limit(6)
        .toArray();

      hadExactMatch = matchingListings.length > 0;

      // Broaden carefully when strict filters (location/condition/budget/wantsCheaper) returned zero,
      // and keep hadExactMatch=false so both Gemini and fallback replies honestly state no exact match exists
      // and never falsely claim the entire store has no lower-priced items in other categories.
      if (!hadExactMatch && !faqIntent && (location || maxPrice !== null || condition || wantsCheaper)) {
        matchingListings = await db
          .collection('listings')
          .find(
            { status: 'approved' },
            { projection: { title: 1, price: 1, condition: 1, location: 1, categoryId: 1, description: 1 } }
          )
          .sort(sortOrder)
          .limit(4)
          .toArray();
      }
    }

    const matchType = greeting
      ? 'none'
      : hadExactMatch
      ? 'exact'
      : matchingListings.length > 0
      ? 'broadened_alternatives'
      : 'none';

    const safeListingsContext = matchingListings.map((item) => ({
      id: item._id.toString(),
      title: item.title,
      price: item.price,
      condition: item.condition,
      location: item.location,
      description: String(item.description || '').slice(0, 160),
      isAlternative: matchType === 'broadened_alternatives',
    }));

    const recommendedCount = greeting ? 0 : safeListingsContext.length;

    const aiClient = getGeminiClient();
    if (!aiClient) {
      const fallbackReply = buildLocalizedFallback({
        parsed,
        matchingListingsCount: recommendedCount,
        faqIntent,
        hadExactMatch,
      });

      return sendSuccess(res, {
        message: 'Assistant response generated (database fallback).',
        data: {
          reply: fallbackReply,
          recommendedListings: safeListingsContext,
          categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
          detectedLanguage: language,
          hasExactMatch: hadExactMatch,
          matchType,
          aiMode: 'database_fallback',
        },
      });
    }

    const languageInstructionMap = {
      bangla: 'Respond naturally in conversational Bengali (বাংলা script). Keep exact brand/product names (like Canon 250D, Hoco ES62, iPhone, Samsung) unchanged.',
      banglish: 'Respond naturally in friendly, everyday Banglish (Bengali written in Latin letters) such as "Hae, amader kache...", "Ji, ... paben", or "Dukkhito, ...". Avoid awkward or unusual slang openers like "Khaeche!". Do NOT reply in stiff formal English. Keep brand/product names unchanged.',
      mixed: 'Respond naturally in the same helpful mixed Bangla/Banglish-English style the user used. Keep exact brand/product names unchanged.',
      hindi: 'Respond naturally in pure Devanagari Hindi matching the user query. Never mix Devanagari and Latin scripts inside the same word (for example, write "स्वीकृत" instead of half-transliterated English words like "अप्रoved", and write "उपलब्ध" / "लिस्टिंग" cleanly in Devanagari). Keep exact product names, brand names, proper nouns, and currency codes (like Canon 250D, Hoco ES62, Samsung, Kena-Becha, BDT) unchanged.',
      urdu: 'Respond naturally in Urdu (Perso-Arabic script). Never mix scripts inside the same word. Keep exact product names, brand names, proper nouns, and currency codes unchanged.',
      arabic: 'Respond naturally in Arabic script. Never mix scripts inside the same word. Keep exact product names, brand names, proper nouns, and currency codes unchanged.',
      english: 'Respond naturally, warmly, and concisely in English.',
    };

    const matchRule =
      matchType === 'exact'
        ? 'The items listed below are exact matches for what the user asked for. Present them clearly as matching items.'
        : matchType === 'broadened_alternatives'
        ? 'There is NO exact match for what the user asked for. The items listed below are ONLY different-category or alternative products. Clearly state FIRST that no exact match for the requested product is currently available. NEVER claim that no products of any category exist in the store or under the budget when items appear below. If you mention any item below (such as an earphone or camera), explicitly identify it as a different-category alternative, NEVER as a matching phone.'
        : 'There are currently no matching items for the requested product. Do not claim that no products of any category exist unless confirmed.';

    const categoryNames = categories.map((c) => c.name);
    const listingsSummary =
      safeListingsContext.length > 0
        ? JSON.stringify(safeListingsContext)
        : '[]';

    const systemPrompt = [
      'You are the Kena-Becha (কেনা-বেচা) Community Marketplace Shopping Assistant.',
      'Language guidance:',
      '- Understand Bangla (বাংলা), Banglish (e.g., valo/bhalo, dam/daam, hajar/hazar, kinte chai, kom dame, ache/ase, puraton/purono), English, mixed sentences, minor typos, and any other language.',
      `- The user appears to be writing in: ${language}.`,
      `- ${languageInstructionMap[language] || languageInstructionMap.english}`,
      'Grounding and safety rules:',
      '1. Only mention or recommend products that appear verbatim in the product list below.',
      '2. Never invent products, prices, discounts, availability, sellers, ratings, or delivery options.',
      '3. If the product list does not match what the user asked for, say so honestly in the user language and suggest browsing our available categories.',
      '4. Never ask for or expose private user data.',
      '5. Never say "I am an AI language model" or "Please write in English". Be friendly, natural, and concise (2–4 sentences unless comparing items).',
      '6. Do not claim you can place orders, modify listings, or process refunds directly.',
      '7. Preserve conversation context from recent messages for follow-up queries like "aro kom dame?" or "Samsung er moddhe dekhao".',
      '8. Use plain friendly bullets (•) instead of markdown asterisks (* ) when listing items.',
      `9. Match status: ${matchRule}`,
      'Helpful marketplace facts:',
      '- Payments & Checkout: Click "Buy Now with Stripe" on any approved listing, enter your shipping address, and complete payment on Stripe Checkout. The server verifies payment directly with Stripe before confirming the order. New orders default to BDT.',
      '- Selling & Moderation: Register as a Seller or apply via "Become a Seller". After admin approval, submit listings from the Seller Dashboard. New listings require admin moderation before appearing publicly.',
      '- Orders & Reviews: After an order is shipped and marked "Delivered" in the Buyer Dashboard, the buyer can leave one verified 1-5 star review for that order.',
      '- Delivery: Sellers update shipping status from their Seller Dashboard; buyers track orders in their Buyer Dashboard. Exact delivery arrangements depend on the seller and listing location.',
      '- Refunds: Paid orders cannot be cancelled directly by the buyer; contact an admin to process a refund.',
      `User search hints: ${JSON.stringify({ maxPrice, location, condition, keywords, wantsCheaper })}`,
      `Available store categories: ${JSON.stringify(categoryNames)}`,
      `Currently available approved items (JSON): ${listingsSummary}`,
    ].join('\n');

    const safeHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${String(h.content || '').slice(0, 400)}`)
          .join('\n')
      : '';

    const fullPrompt = `${systemPrompt}\n\n${safeHistory ? `Conversation History:\n${safeHistory}\n\n` : ''}User: ${message.trim()}`;

    let response;
    let geminiTimeoutId;
    try {
      const timeoutPromise = new Promise((_, reject) => {
        geminiTimeoutId = setTimeout(() => {
          const timeoutErr = new Error('Gemini request timed out');
          timeoutErr.code = 'GEMINI_TIMEOUT';
          reject(timeoutErr);
        }, 8000);
      });
      response = await Promise.race([
        aiClient.models.generateContent({
          model: 'gemini-3.5-flash-lite',
          contents: fullPrompt,
        }),
        timeoutPromise,
      ]);
    } catch (aiError) {
      if (aiError?.status === 429) {
        return sendError(res, {
          statusCode: 429,
          message: 'AI assistant rate limit reached. Please try again shortly.',
        });
      }

      const fallbackReply = buildLocalizedFallback({
        parsed,
        matchingListingsCount: recommendedCount,
        faqIntent,
        hadExactMatch,
      });

      return sendSuccess(res, {
        message: 'Assistant response generated (temporary fallback).',
        data: {
          reply: fallbackReply,
          recommendedListings: safeListingsContext,
          categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
          detectedLanguage: language,
          hasExactMatch: hadExactMatch,
          matchType,
          aiMode: 'database_fallback',
        },
      });
    } finally {
      if (geminiTimeoutId) clearTimeout(geminiTimeoutId);
    }

    const rawReplyText = response?.text || '';
    if (
      !rawReplyText ||
      hasInternalPromptLeak(rawReplyText) ||
      hasMixedScriptCorruption(rawReplyText)
    ) {
      const safeFallbackReply = buildLocalizedFallback({
        parsed,
        matchingListingsCount: recommendedCount,
        faqIntent,
        hadExactMatch,
      });

      return sendSuccess(res, {
        message: 'Assistant response generated (safe fallback).',
        data: {
          reply: safeFallbackReply,
          recommendedListings: safeListingsContext,
          categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
          detectedLanguage: language,
          hasExactMatch: hadExactMatch,
          matchType,
          aiMode: 'database_fallback',
        },
      });
    }

    const replyText = cleanReplyFormatting(rawReplyText);

    return sendSuccess(res, {
      message: 'Assistant response generated.',
      data: {
        reply: replyText,
        recommendedListings: safeListingsContext,
        categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
        detectedLanguage: language,
        hasExactMatch: hadExactMatch,
        matchType,
        aiMode: 'gemini',
      },
    });
  } catch (error) {
    return next(error);
  }
}
