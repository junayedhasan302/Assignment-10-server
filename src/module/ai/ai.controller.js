import { GoogleGenAI } from '@google/genai';
import { getDB } from '../../config/db.js';
import { escapeRegex } from '../../utils/query.js';
import { sendError, sendSuccess } from '../../utils/response.js';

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

/**
 * Extracts basic budget, location, and keywords from a natural-language query
 * so MongoDB returns the most relevant approved listings.
 */
function parseSearchHints(message) {
  const text = message.toLowerCase();
  let maxPrice = null;

  const priceMatch = text.match(/(?:under|below|max|budget|less than|<)\s*(?:bdt|tk|৳|\$)?\s*([\d,]+)/i);
  if (priceMatch) {
    const parsed = Number(priceMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(parsed) && parsed > 0) maxPrice = parsed;
  }

  let location = '';
  const locMatch = message.match(/\bin\s+([A-Za-z][A-Za-z\s]{1,25}?)(?:\s|$|[.,!?])/i);
  if (locMatch) {
    location = locMatch[1].trim();
  }

  const stopWords = new Set([
    'i', 'am', 'looking', 'for', 'a', 'an', 'the', 'used', 'new', 'need', 'want',
    'under', 'below', 'in', 'bdt', 'tk', 'usd', 'price', 'cheap', 'good', 'best',
    'please', 'find', 'me', 'show', 'listings', 'product', 'products', 'buy', 'are',
    'here', 'how', 'do', 'does', 'work', 'what', 'can', 'you', 'tell', 'about',
    'available', 'item', 'items', 'have', 'any', 'all', 'some', 'there', 'currently',
    'browse', 'list', 'give', 'get', 'see', 'sale', 'on', 'to', 'of', 'is', 'it',
    'with', 'your', 'our', 'this', 'that', 'store', 'marketplace', 'shop', 'hello', 'hi',
  ]);
  const keywords = text
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !stopWords.has(w) && !/^\d+$/.test(w))
    .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));

  return { maxPrice, location, keywords };
}

function buildFaqFallback(text) {
  if (/payment|stripe|pay|checkout|refund/i.test(text)) {
    return 'On kena-becha (কেনা-বেচা), click "Buy Now with Stripe" on any approved listing, enter your shipping address, and complete payment on Stripe Checkout. Our server verifies your payment directly with Stripe before confirming your order.';
  }
  if (/review|rating/i.test(text)) {
    return 'Once your order is shipped and you mark it as "Delivered" in your Buyer Dashboard, you can leave one verified 1–5 star review for that order.';
  }
  if (/sell|seller|listing|approve|approval/i.test(text)) {
    return 'To sell on kena-becha, register as a Seller or apply via "Become a Seller". Once an admin approves your seller account, you can create listings from your Seller Dashboard (new listings are reviewed by an admin before going live).';
  }
  return null;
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
    const { maxPrice, location, keywords } = parseSearchHints(message);

    const listingFilter = { status: 'approved' };
    if (maxPrice !== null) {
      listingFilter.price = { $lte: maxPrice };
    }
    if (location) {
      listingFilter.location = new RegExp(escapeRegex(location), 'i');
    }
    if (keywords.length > 0) {
      const kwRegex = new RegExp(keywords.map(escapeRegex).join('|'), 'i');
      listingFilter.$or = [{ title: kwRegex }, { description: kwRegex }];
    }

    let matchingListings = await db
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
      .sort({ isFeatured: -1, views: -1, createdAt: -1 })
      .limit(6)
      .toArray();

    // Broaden if strict filter returned 0 results
    if (matchingListings.length === 0 && (location || maxPrice !== null)) {
      matchingListings = await db
        .collection('listings')
        .find(
          { status: 'approved' },
          { projection: { title: 1, price: 1, condition: 1, location: 1, categoryId: 1, description: 1 } }
        )
        .sort({ isFeatured: -1, views: -1 })
        .limit(4)
        .toArray();
    }

    const categories = await db
      .collection('categories')
      .find({ isActive: true }, { projection: { name: 1, description: 1 } })
      .toArray();

    const safeListingsContext = matchingListings.map((item) => ({
      id: item._id.toString(),
      title: item.title,
      price: item.price,
      condition: item.condition,
      location: item.location,
      description: String(item.description || '').slice(0, 160),
    }));

    const aiClient = getGeminiClient();
    if (!aiClient) {
      const faqAnswer = buildFaqFallback(message);
      const fallbackReply = faqAnswer
        ? `${faqAnswer} (Note: Add GEMINI_API_KEY in server/.env for full conversational Gemini AI.)`
        : safeListingsContext.length > 0
          ? `Here are ${safeListingsContext.length} approved listing(s) on kena-becha matching your request. (Note: Add GEMINI_API_KEY in server/.env for full conversational Gemini AI.)`
          : 'No approved listings currently match your exact criteria in the database. Try browsing all categories or adjusting your budget/location.';

      return sendSuccess(res, {
        message: 'Assistant response generated (database fallback).',
        data: {
          reply: fallbackReply,
          recommendedListings: safeListingsContext,
          categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
          aiMode: 'database_fallback',
        },
      });
    }

    const systemPrompt = [
      'You are the kena-becha (কেনা-বেচা) Community Marketplace Shopping Assistant.',
      'STRICT RULES:',
      '1. ONLY recommend products present in the APPROVED_LISTINGS JSON below.',
      '2. NEVER invent a product, price, seller, or availability.',
      '3. If no listing matches, state honestly that none currently match in the database and suggest available categories.',
      '4. Never ask for or expose private user data.',
      '5. Keep answers concise, helpful, and accurate.',
      'MARKETPLACE_FAQ (use only for general platform questions):',
      '- Payments & Checkout: Click "Buy Now with Stripe" on any approved listing, enter your shipping address, and complete payment on Stripe Checkout. The server verifies payment directly with Stripe before confirming the order. New orders default to BDT.',
      '- Selling & Moderation: Register as a Seller or apply via "Become a Seller". After admin approval, you can submit listings from the Seller Dashboard. New listings require admin moderation before appearing publicly.',
      '- Orders & Reviews: After an order is shipped and marked "Delivered" in the Buyer Dashboard, the buyer can leave one verified 1-5 star review for that order.',
      '- Refunds: Paid orders cannot be cancelled directly by the buyer; contact an admin to process a refund.',
      `AVAILABLE_CATEGORIES: ${JSON.stringify(categories.map((c) => c.name))}`,
      `APPROVED_LISTINGS: ${JSON.stringify(safeListingsContext)}`,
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

      const faqAnswer = buildFaqFallback(message);
      const fallbackReply = faqAnswer
        ? faqAnswer
        : safeListingsContext.length > 0
          ? `Gemini AI is temporarily busy, so here are ${safeListingsContext.length} approved listing(s) from our database matching your request.`
          : 'Gemini AI is temporarily busy right now, and no approved listings matched your exact criteria. Please try browsing all categories or try again shortly.';

      return sendSuccess(res, {
        message: 'Assistant response generated (temporary fallback).',
        data: {
          reply: fallbackReply,
          recommendedListings: safeListingsContext,
          categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
          aiMode: 'database_fallback',
        },
      });
    } finally {
      if (geminiTimeoutId) clearTimeout(geminiTimeoutId);
    }

    const replyText = response?.text || 'I could not generate a response right now. Please try again.';

    return sendSuccess(res, {
      message: 'Assistant response generated.',
      data: {
        reply: replyText,
        recommendedListings: safeListingsContext,
        categories: categories.map((c) => ({ id: c._id.toString(), name: c.name })),
        aiMode: 'gemini',
      },
    });
  } catch (error) {
    return next(error);
  }
}
