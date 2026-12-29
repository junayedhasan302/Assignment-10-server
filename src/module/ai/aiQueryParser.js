const BENGALI_DIGIT_MAP = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

const BANGLISH_MARKERS = new Set([
  'ache', 'ase', 'acche', 'achi', 'chai', 'kinte', 'bechte', 'dekhao', 'dekhaw', 'dekhan',
  'taka', 'takar', 'hajar', 'hazar', 'moddhe', 'modhe', 'dame', 'dam', 'daam', 'kom', 'beshi',
  'valo', 'bhalo', 'bhal', 'puraton', 'purono', 'notun', 'kemon', 'koto', 'pabo', 'pawa',
  'amar', 'amake', 'ekta', 'kono', 'aro', 'ar', 'ebong', 'kintu', 'lagbe', 'dorkar', 'hobe',
  'korbo', 'kore', 'korte', 'er', 'te', 'ei', 'oi', 'ki', 'kivabe', 'kibhabe', 'bhai', 'apu',
  'chobi', 'jaiga', 'bajar', 'bikri', 'kena', 'becha', 'jabe', 'parbo', 'nibo', 'naki',
  'salam', 'assalamualaikum', 'assalam', 'nomoskar',
  'kichu', 'kisu', 'dekhte', 'khujte', 'khujchi', 'thakle', 'onno', 'ta', 'ti', 'gulo', 'taile', 'tahole',
]);

const PRODUCT_SYNONYMS = [
  { terms: ['ফোন', 'মোবাইল', 'স্মার্টফোন', 'ফোনে', 'मोबाइल', 'फोन', 'موبائل', 'فون', 'هاتف', 'هواتف', 'phone', 'phones', 'mobile', 'smartphone', 'smartphones', 'foun', 'fon'], canonical: 'phone' },
  { terms: ['আইফোন', 'iphone', 'iphon'], canonical: 'iphone' },
  { terms: ['স্যামসাং', 'samsung', 'samsang', 'samsun'], canonical: 'samsung' },
  { terms: ['ল্যাপটপ', 'কম্পিউটার', 'laptop', 'laptops', 'laptap', 'leptop', 'computer', 'macbook'], canonical: 'laptop' },
  { terms: ['ক্যামেরা', 'ডিএসএলআর', 'camera', 'cameras', 'dslr', 'camra', 'kemera', 'canon', 'nikon', 'sony'], canonical: 'camera' },
  { terms: ['ইয়ারফোন', 'ইয়ারফোন', 'হেডফোন', 'নেকব্যান্ড', 'earphone', 'earphones', 'headphone', 'headphones', 'neckband', 'earbud', 'earbuds', 'airpods', 'hoco'], canonical: 'earphone' },
  { terms: ['বই', 'টেক্সটবুক', 'book', 'books', 'boi', 'textbook'], canonical: 'book' },
  { terms: ['ঘড়ি', 'ঘড়ি', 'স্মার্টওয়াচ', 'watch', 'smartwatch', 'ghori'], canonical: 'watch' },
  { terms: ['ফার্নিচার', 'চেয়ার', 'টেবিল', 'furniture', 'chair', 'table'], canonical: 'furniture' },
  { terms: ['ব্যাগ', 'bag', 'backpack'], canonical: 'bag' },
  { terms: ['ট্যাবলেট', 'ট্যাব', 'tablet', 'ipad', 'tab'], canonical: 'tablet' },
];

const LOCATION_SYNONYMS = [
  { terms: ['ঢাকা', 'ঢাকায়', 'ঢাকায়', 'dhaka'], canonical: 'Dhaka' },
  { terms: ['চট্টগ্রাম', 'চিটাগং', 'chattogram', 'chittagong'], canonical: 'Chattogram' },
  { terms: ['সিলেট', 'sylhet'], canonical: 'Sylhet' },
  { terms: ['রাজশাহী', 'rajshahi'], canonical: 'Rajshahi' },
  { terms: ['খুলনা', 'khulna'], canonical: 'Khulna' },
  { terms: ['বরিশাল', 'barishal', 'barisal'], canonical: 'Barishal' },
  { terms: ['রংপুর', 'rangpur'], canonical: 'Rangpur' },
  { terms: ['ময়মনসিংহ', 'ময়মনসিংহ', 'mymensingh'], canonical: 'Mymensingh' },
];

const CONDITION_SYNONYMS = [
  { terms: ['like new', 'like-new', 'প্রায় নতুন', 'প্রায় নতুন', 'ekdom notun', 'fresh'], canonical: 'like-new' },
  { terms: ['brand new', 'নতুন', 'notun'], canonical: 'new' },
  { terms: ['ভালো', 'ভাল', 'valo', 'bhalo', 'good condition', 'good'], canonical: 'good' },
  { terms: ['মোটামুটি', 'fair'], canonical: 'fair' },
  { terms: ['পুরাতন', 'পুরনো', 'ইউজড', 'puraton', 'purono', 'second hand', 'second-hand', 'used'], canonical: 'used' },
];

const ENGLISH_STOP_WORDS = new Set([
  'i', 'am', 'looking', 'for', 'a', 'an', 'the', 'need', 'want', 'under', 'below', 'max',
  'budget', 'less', 'than', 'in', 'at', 'on', 'to', 'of', 'is', 'it', 'are', 'be', 'do',
  'does', 'did', 'can', 'could', 'would', 'should', 'please', 'find', 'me', 'show', 'give',
  'get', 'see', 'list', 'listings', 'product', 'products', 'item', 'items', 'buy', 'sell',
  'available', 'have', 'has', 'any', 'all', 'some', 'there', 'here', 'this', 'that', 'with',
  'your', 'our', 'about', 'how', 'what', 'which', 'where', 'when', 'who', 'why', 'work',
  'works', 'price', 'prices', 'cheap', 'cheaper', 'affordable', 'best', 'good', 'used',
  'new', 'second', 'hand', 'condition', 'bdt', 'tk', 'taka', 'usd', 'delivery', 'review',
  'reviews', 'payment', 'payments', 'stripe', 'checkout', 'refund', 'seller', 'store',
  'marketplace', 'shop', 'hello', 'hi', 'hey', 'currently', 'browse', 'sale', 'from',
  'and', 'or', 'my', 'you', 'us', 'tell', 'more', 'lower', 'range', 'within',
]);

export function normalizeDigits(text) {
  return String(text || '').replace(/[০-৯]/g, (d) => BENGALI_DIGIT_MAP[d] || d);
}

/**
 * Classifies the user's primary language/script automatically without requiring a selector.
 */
export function detectLanguage(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return 'english';

  const hasBengaliScript = /[\u0980-\u09FF]/.test(text);
  const hasArabicScript = /[\u0600-\u06FF]/.test(text);
  const hasUrduChars = /[ٹڈڑںےہپچژگ]/.test(text);
  const hasDevanagariScript = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[a-zA-Z]/.test(text);

  if (hasArabicScript && hasUrduChars) return 'urdu';
  if (hasArabicScript) return 'arabic';
  if (hasDevanagariScript) return 'hindi';
  if (hasBengaliScript && hasLatin) return 'mixed';
  if (hasBengaliScript) return 'bangla';

  const tokens = text
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let banglishHits = 0;
  let englishHits = 0;
  for (const tok of tokens) {
    if (BANGLISH_MARKERS.has(tok)) banglishHits += 1;
    else if (ENGLISH_STOP_WORDS.has(tok)) englishHits += 1;
  }

  if (banglishHits >= 1 && (englishHits >= 2 || (tokens.includes('e') && englishHits >= 1))) {
    return 'mixed';
  }
  if (banglishHits >= 1) return 'banglish';
  return 'english';
}

function extractMaxPrice(normalizedText) {
  const text = normalizedText.toLowerCase();

  // Handle "10k", "15 k", "10.5k"
  const kMatch = text.match(
    /(?:under|below|max|budget|within|less\s+than|<|moddhe|modhe|er\s+moddhe)?\s*(\d+(?:\.\d+)?)\s*k\b/i
  );
  if (kMatch) {
    const val = Math.round(Number(kMatch[1]) * 1000);
    if (!Number.isNaN(val) && val > 0) return val;
  }

  // Handle "10 hajar", "15 hazar", "১০ হাজার", "10 হাজার"
  const hajarMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:hajar|hazar|হাজার)/i);
  if (hajarMatch) {
    const val = Math.round(Number(hajarMatch[1]) * 1000);
    if (!Number.isNaN(val) && val > 0) return val;
  }

  // Handle "under 15000", "15000 takar moddhe", "15000 টাকার মধ্যে", "budget 15000"
  const directMatch = text.match(
    /(?:under|below|max|budget|within|less\s+than|<)\s*(?:bdt|tk|taka|৳|\$)?\s*([\d,]+)/i
  );
  if (directMatch) {
    const val = Number(directMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(val) && val > 0) return val;
  }

  const suffixMatch = text.match(/([\d,]{3,})\s*(?:takar|taka|tk|bdt|টাকার|টাকা)\s*(?:moddhe|modhe|er|মধ্যে|ভিতরে)?/i);
  if (suffixMatch) {
    const val = Number(suffixMatch[1].replace(/,/g, ''));
    if (!Number.isNaN(val) && val > 0) return val;
  }

  return null;
}

function extractLocation(text) {
  const lower = text.toLowerCase();
  for (const loc of LOCATION_SYNONYMS) {
    if (loc.terms.some((t) => lower.includes(t.toLowerCase()))) {
      return loc.canonical;
    }
  }
  const enMatch = text.match(/\bin\s+([A-Za-z][A-Za-z\s]{1,22}?)(?:\s|$|[.,!?])/i);
  if (enMatch) {
    const candidate = enMatch[1].trim();
    if (!ENGLISH_STOP_WORDS.has(candidate.toLowerCase()) && !BANGLISH_MARKERS.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return '';
}

function extractCondition(text) {
  const lower = text.toLowerCase();
  for (const cond of CONDITION_SYNONYMS) {
    if (cond.terms.some((t) => lower.includes(t.toLowerCase()))) {
      return cond.canonical;
    }
  }
  return '';
}

function extractProductKeywords(normalizedText) {
  const lower = normalizedText.toLowerCase();
  const matched = new Set();

  for (const entry of PRODUCT_SYNONYMS) {
    for (const term of entry.terms) {
      const termLower = term.toLowerCase();
      const matchedTerm = /^[a-z0-9\s-]+$/i.test(termLower)
        ? new RegExp(`\\b${termLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower)
        : lower.includes(termLower);
      if (matchedTerm) {
        matched.add(entry.canonical);
        // Preserve exact brand/product term if Latin and distinct
        if (/^[a-z0-9]+$/i.test(term) && term.length >= 3 && term !== entry.canonical && !['foun', 'fon', 'laptap', 'leptop', 'camra', 'kemera', 'samsang', 'samsun', 'iphon', 'boi', 'ghori'].includes(term)) {
          matched.add(termLower);
        }
      }
    }
  }

  // Also keep non-stop Latin brand/product words (e.g., "canon", "250d", "pixel", "oneplus", "macbook")
  const latinTokens = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        !ENGLISH_STOP_WORDS.has(w) &&
        !BANGLISH_MARKERS.has(w) &&
        !/^\d+$/.test(w) &&
        !/^\d+k$/i.test(w)
    );

  for (const tok of latinTokens) {
    if (['foun', 'fon', 'laptap', 'leptop', 'camra', 'kemera', 'samsang', 'samsun', 'iphon', 'boi', 'ghori', 'dhaka', 'sylhet', 'khulna', 'rajshahi', 'chittagong', 'chattogram', 'barishal', 'rangpur', 'mymensingh'].includes(tok)) {
      continue;
    }
    matched.add(tok.length > 4 && tok.endsWith('s') ? tok.slice(0, -1) : tok);
  }

  return Array.from(matched);
}

export function isGreetingOnly(text) {
  const cleaned = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[!.?,।]+/g, '')
    .trim();
  if (!cleaned) return false;
  return /^(hi|hello|hey|salam|assalamualaikum|assalamu alaikum|assalam|nomoskar|হ্যালো|হাই|সালাম|আসসালামু আলাইকুম|নমস্কার|مرحبا|السلام عليكم|नमस्ते)$/i.test(
    cleaned
  );
}

export function detectFaqIntent(text) {
  if (/payment|stripe|pay|checkout|refund|পেমেন্ট|টাকা.*কীভাবে|রিফান্ড|kivabe.*pay|kibhabe.*pay/i.test(text)) {
    return 'payment';
  }
  if (/review|rating|রিভিউ|রেটিং/i.test(text)) {
    return 'review';
  }
  if (/delivery|shipping|ডেলিভারি|শিপিং|পাঠানো/i.test(text)) {
    return 'delivery';
  }
  if (/how\s+to\s+sell|become.*seller|bechte\s*chai|bikri\s*kor|বিক্রি\s*কর|সেলার\s*হ|অ্যাপ্রুভ/i.test(text)) {
    return 'sell';
  }
  return null;
}

/**
 * Full multilingual query parser combining current message with recent user history
 * so follow-ups like "aro kom dame?" or "Samsung er moddhe dekhao" retain context.
 */
export function parseMultilingualQuery(message, history = []) {
  const raw = String(message || '').trim();
  const normalized = normalizeDigits(raw);
  const language = detectLanguage(raw);
  const wantsCheaper = /aro\s*kom|ar\s*kom|kom\s*dam|cheaper|lower\s*price|আরও?\s*কম|কম\s*দাম/i.test(normalized);

  let maxPrice = extractMaxPrice(normalized);
  let location = extractLocation(normalized);
  let condition = extractCondition(normalized);
  let keywords = extractProductKeywords(normalized);
  const faqIntent = detectFaqIntent(normalized);
  const greeting = isGreetingOnly(raw);

  // Pull previous search context from recent user history for short follow-ups
  // Never leak keywords across different scripts (e.g., Banglish -> Hindi/Urdu/Arabic).
  if (!greeting && !faqIntent && Array.isArray(history) && history.length > 0 && (keywords.length <= 1 || wantsCheaper)) {
    const prevUserMessages = history
      .filter((h) => h?.role === 'user' && typeof h.content === 'string' && h.content.trim() !== raw)
      .slice(-3)
      .reverse();

    for (const prev of prevUserMessages) {
      const prevLang = detectLanguage(prev.content);
      const sameFamily =
        prevLang === language ||
        (['bangla', 'banglish', 'mixed', 'english'].includes(prevLang) &&
          ['bangla', 'banglish', 'mixed', 'english'].includes(language));
      if (!sameFamily) continue;

      const prevNorm = normalizeDigits(prev.content);
      if (keywords.length === 0) {
        const prevKw = extractProductKeywords(prevNorm);
        if (prevKw.length > 0) keywords = prevKw;
      }
      if (!location) {
        location = extractLocation(prevNorm);
      }
      if (maxPrice === null && !wantsCheaper) {
        const prevPrice = extractMaxPrice(prevNorm);
        if (prevPrice !== null) maxPrice = prevPrice;
      }
      if (!condition) {
        condition = extractCondition(prevNorm);
      }
      if (keywords.length > 0) break;
    }
  }

  return {
    language,
    maxPrice,
    location,
    condition,
    keywords,
    wantsCheaper,
    faqIntent,
    greeting,
  };
}

function formatBudgetPhrase(maxPrice, language) {
  if (!maxPrice) return '';
  const formatted = Number(maxPrice).toLocaleString('en-US');
  if (language === 'bangla' || language === 'mixed') return `${formatted} টাকার মধ্যে`;
  if (language === 'banglish') return `${formatted} takar moddhe`;
  if (language === 'hindi') return `${formatted} रुपये के अंदर`;
  if (language === 'urdu') return `${formatted} روپے کے اندر`;
  if (language === 'arabic') return `بميزانية أقل من ${formatted}`;
  return `under ${formatted} BDT`;
}

function formatKeywordPhrase(keywords, language) {
  if (!Array.isArray(keywords) || keywords.length === 0) {
    if (language === 'bangla' || language === 'mixed') return 'পণ্য';
    if (language === 'banglish') return 'listing';
    if (language === 'hindi') return 'प्रोडक्ट';
    if (language === 'urdu') return 'پروڈکٹ';
    if (language === 'arabic') return 'منتج';
    return 'item';
  }
  if (language === 'hindi') {
    const map = {
      phone: 'मोबाइल फोन',
      laptop: 'लैपटॉप',
      camera: 'कैमरा',
      earphone: 'ईयरफोन',
      watch: 'घड़ी',
      book: 'किताब',
      tablet: 'टैबलेट',
      bag: 'बैग',
      furniture: 'फर्नीचर',
    };
    return keywords
      .slice(0, 2)
      .map((k) => map[k] || k)
      .join(' ');
  }
  return keywords.slice(0, 2).join(' ');
}

export function buildLocalizedFallback({ parsed, matchingListingsCount, faqIntent, hadExactMatch = true }) {
  const { language, greeting, maxPrice, keywords } = parsed;
  const budgetPhrase = formatBudgetPhrase(maxPrice, language);
  const termPhrase = formatKeywordPhrase(keywords, language);

  if (greeting) {
    if (language === 'bangla') {
      return 'হ্যালো! কী খুঁজছেন? আপনি বাংলায়, Banglish-এ অথবা English-এ লিখে পণ্য, বাজেট বা শহরের নাম জানাতে পারেন।';
    }
    if (language === 'mixed') {
      return 'হ্যালো! কী খুঁজছেন? বাংলা, Banglish বা English-এ product, budget বা location লিখে জানান।';
    }
    if (language === 'banglish') {
      return 'Hello! Ki khujchen? Bangla, Banglish ba English-e likhun — ami real approved listing theke dekhiye dibo.';
    }
    if (language === 'hindi') {
      return 'नमस्ते! आप क्या खोज रहे हैं? आप अपनी भाषा में प्रोडक्ट या बजट लिख सकते हैं।';
    }
    if (language === 'urdu') {
      return 'السلام علیکم! آپ کیا تلاش کر رہے ہیں؟ آپ اپنی زبان میں پروڈکٹ یا بجٹ لکھ سکتے ہیں۔';
    }
    if (language === 'arabic') {
      return 'مرحبًا! ما الذي تبحث عنه؟ يمكنك كتابة اسم المنتج أو الميزانية وسأساعدك من القوائم المتاحة.';
    }
    return 'Hello! What are you looking for today? You can ask in Bangla, Banglish, or English by product, budget, or city.';
  }

  if (faqIntent === 'payment') {
    if (language === 'bangla' || language === 'mixed') {
      return 'Kena-Becha-তে যেকোনো অনুমোদিত লিস্টিংয়ে "Buy Now with Stripe" ক্লিক করে ডেলিভারি ঠিকানা দিয়ে Stripe Checkout-এর মাধ্যমে পেমেন্ট করতে পারবেন। আমাদের সার্ভার সরাসরি Stripe থেকে পেমেন্ট যাচাই করে অর্ডার নিশ্চিত করে। নতুন অর্ডার BDT-তে প্রসেস হয়।';
    }
    if (language === 'banglish') {
      return 'Kena-Becha-te approved listing-e "Buy Now with Stripe" click kore shipping address din ar Stripe Checkout diye payment korun. Server direct Stripe theke verify kore order confirm kore. Notun order BDT-te hoy.';
    }
    if (language === 'hindi') {
      return 'Kena-Becha पर किसी भी approved listing पर "Buy Now with Stripe" क्लिक करके shipping address दें और Stripe Checkout से भुगतान करें। हमारा सर्वर Stripe से सीधे भुगतान verify करता है।';
    }
    if (language === 'urdu') {
      return 'Kena-Becha پر کسی بھی approved listing پر "Buy Now with Stripe" کلک کرکے shipping address دیں اور Stripe Checkout سے ادائیگی کریں۔';
    }
    if (language === 'arabic') {
      return 'في Kena-Becha، اضغط على "Buy Now with Stripe" في أي قائمة معتمدة وأكمل الدفع عبر Stripe Checkout حيث يتم التحقق من الدفع مباشرة من الخادم.';
    }
    return 'On Kena-Becha (কেনা-বেচা), click "Buy Now with Stripe" on any approved listing, enter your shipping address, and complete payment on Stripe Checkout. Our server verifies payment directly with Stripe before confirming your order. New orders default to BDT.';
  }

  if (faqIntent === 'review') {
    if (language === 'bangla' || language === 'mixed') {
      return 'আপনার অর্ডারটি শিপ হওয়ার পর Buyer Dashboard থেকে "Delivered" হিসেবে চিহ্নিত করলে ওই অর্ডারের জন্য ১–৫ স্টারের একটি যাচাইকৃত রিভিউ দিতে পারবেন।';
    }
    if (language === 'banglish') {
      return 'Order ship howar por Buyer Dashboard theke "Delivered" mark korle apni oi order-er jonno ekta verified 1–5 star review dite parben.';
    }
    return 'Once your order is shipped and marked as "Delivered" in your Buyer Dashboard, you can leave one verified 1–5 star review for that order.';
  }

  if (faqIntent === 'sell') {
    if (language === 'bangla' || language === 'mixed') {
      return 'Kena-Becha-তে বিক্রি করতে Seller হিসেবে রেজিস্ট্রেশন করুন অথবা "Become a Seller" পেজ থেকে আবেদন করুন। অ্যাডমিন আপনার অ্যাকাউন্ট অনুমোদন করলে Seller Dashboard থেকে লিস্টিং যোগ করতে পারবেন।';
    }
    if (language === 'banglish') {
      return 'Kena-Becha-te bikri korte Seller hishebe register korun ba "Become a Seller" page theke apply korun. Admin approve korle Seller Dashboard theke listing post korte parben.';
    }
    return 'To sell on Kena-Becha, register as a Seller or apply via "Become a Seller". Once an admin approves your seller account, you can submit listings from your Seller Dashboard (reviewed by an admin before going live).';
  }

  if (faqIntent === 'delivery') {
    if (language === 'bangla' || language === 'mixed') {
      return 'অর্ডার নিশ্চিত হলে বিক্রেতা Seller Dashboard থেকে শিপমেন্ট আপডেট করেন এবং আপনি Buyer Dashboard-এ অর্ডার স্ট্যাটাস ট্র্যাক করতে পারবেন। নির্দিষ্ট শহরের ডেলিভারি সম্পর্কে জানতে পণ্যের লোকেশন দেখুন।';
    }
    if (language === 'banglish') {
      return 'Order confirm hole seller Seller Dashboard theke shipment update koren, ar apni Buyer Dashboard-e status track korte parben. Specific city delivery-r jonno listing-er location check korun.';
    }
    return 'After payment is confirmed, the seller updates shipping status from the Seller Dashboard and you can track your order in the Buyer Dashboard. Exact delivery options depend on the seller and listing location.';
  }

  // Exact match found in DB
  if (hadExactMatch && matchingListingsCount > 0) {
    if (language === 'bangla') {
      return `আমাদের ডেটাবেসে আপনার অনুরোধের সাথে মিল থাকা ${matchingListingsCount}টি অনুমোদিত লিস্টিং পাওয়া গেছে। নিচে দেখুন:`;
    }
    if (language === 'mixed') {
      return `আপনার request অনুযায়ী ${matchingListingsCount}টি approved listing পাওয়া গেছে। নিচে দেখতে পারেন:`;
    }
    if (language === 'banglish') {
      return `Apnar request-er sathe match kora ${matchingListingsCount}ta approved listing pawa geche. Niche dekhun:`;
    }
    if (language === 'hindi') {
      return `आपके अनुरोध से मिलती ${matchingListingsCount} स्वीकृत लिस्टिंग मिली हैं। नीचे देखें:`;
    }
    if (language === 'urdu') {
      return `آپ کی درخواست کے مطابق ${matchingListingsCount} منظور شدہ لسٹنگ دستیاب ہیں۔ نیچے دیکھیں:`;
    }
    if (language === 'arabic') {
      return `تم العثور على ${matchingListingsCount} من القوائم المعتمدة المطابقة لطلبك. يمكنك مشاهدتها أدناه:`;
    }
    return `Here are ${matchingListingsCount} approved listing(s) from our database matching your request.`;
  }

  // No exact match found (even if broadened alternatives were returned)
  const altSuffixBn = matchingListingsCount > 0 ? ' তবে নিচে বিকল্প হিসেবে অন্য কিছু অনুমোদিত লিস্টিং দেওয়া হলো।' : ' অন্য ক্যাটাগরি বা বাজেট দিয়ে চেষ্টা করুন।';
  const altSuffixEn = matchingListingsCount > 0 ? ' Some other available listings are shown below as alternatives.' : ' Try browsing available categories or adjusting your budget or location.';
  const altSuffixHi = matchingListingsCount > 0 ? ' विकल्प के तौर पर नीचे कुछ अन्य उपलब्ध लिस्टिंग दिखाई गई हैं।' : ' आप अन्य श्रेणियाँ या बजट आज़मा सकते हैं।';
  const altSuffixUr = matchingListingsCount > 0 ? ' متبادل کے طور پر نیچے کچھ دیگر دستیاب لسٹنگ دکھائی گئی ہیں۔' : ' آپ دوسری کیٹیگری یا بجٹ آزما سکتے ہیں۔';

  if (language === 'bangla') {
    return `${budgetPhrase ? `${budgetPhrase} ` : 'এই মুহূর্তে '}অনুমোদিত ${termPhrase} এখন পাওয়া যাচ্ছে না।${altSuffixBn}`;
  }
  if (language === 'mixed') {
    return `${budgetPhrase ? `${budgetPhrase} ` : 'এই মুহূর্তে '}approved ${termPhrase} এখন পাওয়া যাচ্ছে না।${altSuffixBn}`;
  }
  if (language === 'banglish') {
    return `${budgetPhrase ? `${budgetPhrase} ` : 'Ei muhurte '}approved ${termPhrase} ekhon pawa jacche na.${matchingListingsCount > 0 ? ' Tobe bikalpo hishebe niche onno approved listing-gulo dekhate pari.' : ' Onno category ba budget diye try korun.'}`;
  }
  if (language === 'hindi') {
    return `${budgetPhrase ? `${budgetPhrase} ` : 'अभी '}कोई स्वीकृत ${termPhrase} लिस्टिंग उपलब्ध नहीं है।${altSuffixHi}`;
  }
  if (language === 'urdu') {
    return `${budgetPhrase ? `${budgetPhrase} ` : 'اس وقت '}کوئی منظور شدہ ${termPhrase} لسٹنگ دستیاب نہیں ہے۔${altSuffixUr}`;
  }
  if (language === 'arabic') {
    return `لا توجد حاليًا قائمة معتمدة مطابقة لـ ${termPhrase}${budgetPhrase ? ` ${budgetPhrase}` : ''}. يمكنك تصفح الفئات المتاحة.`;
  }
  return `No approved ${termPhrase} listings currently match${budgetPhrase ? ` ${budgetPhrase}` : ''}.${altSuffixEn}`;
}
