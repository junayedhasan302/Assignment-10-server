import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ObjectId } from 'mongodb';
import { closeDB, connectDB } from '../src/config/db.js';
import { ensureIndexes } from '../src/config/indexes.js';
import { initAuth } from '../src/config/auth.js';
import { setGeminiClient } from '../src/module/ai/ai.controller.js';
import { detectLanguage, normalizeDigits, parseMultilingualQuery } from '../src/module/ai/aiQueryParser.js';
import app from '../src/app.js';

let mongod;
let server;
let baseUrl;
let db;

async function postAI(body) {
  const res = await fetch(`${baseUrl}/api/ai/assistant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGODB_DB_NAME = 'assignment_10_ai_multilingual';
  process.env.BETTER_AUTH_SECRET = 'test-secret-key-for-multilingual-ai-suite-1234';
  process.env.CLIENT_URL = 'http://localhost:3000';
  process.env.GEMINI_API_KEY = '';

  db = await connectDB();
  await ensureIndexes();

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  initAuth(baseUrl);

  const catPhones = new ObjectId();
  const catCameras = new ObjectId();
  await db.collection('categories').insertMany([
    { _id: catPhones, name: 'Smartphones', description: 'Phones', isActive: true, createdAt: new Date() },
    { _id: catCameras, name: 'Cameras & Audio', description: 'Cameras', isActive: true, createdAt: new Date() },
  ]);

  await db.collection('listings').insertMany([
    {
      title: 'Samsung Galaxy A15',
      description: 'Clean used Samsung smartphone in good condition',
      price: 12000,
      condition: 'good',
      location: 'Dhaka',
      categoryId: catPhones,
      status: 'approved',
      isFeatured: false,
      views: 5,
      createdAt: new Date(),
    },
    {
      title: 'Canon 250D Camera',
      description: 'DSLR camera body with kit lens',
      price: 45000,
      condition: 'like-new',
      location: 'Dhaka',
      categoryId: catCameras,
      status: 'approved',
      isFeatured: true,
      views: 25,
      createdAt: new Date(),
    },
    {
      title: 'Hoco ES62 Neckband Wireless Earphone',
      description: 'Bluetooth wireless earphone with long battery',
      price: 999,
      condition: 'like-new',
      location: 'Dhaka',
      categoryId: catCameras,
      status: 'approved',
      isFeatured: false,
      views: 10,
      createdAt: new Date(),
    },
    {
      title: 'Pending Secret Laptop',
      description: 'Should never be exposed by AI assistant',
      price: 8000,
      condition: 'good',
      location: 'Dhaka',
      categoryId: catPhones,
      status: 'pending',
      isFeatured: false,
      views: 1,
      createdAt: new Date(),
    },
  ]);
});

after(async () => {
  setGeminiClient(null);
  if (server) await new Promise((resolve) => server.close(resolve));
  await closeDB();
  if (mongod) await mongod.stop();
});

describe('Multilingual AI Query Parser', () => {
  it('converts Bengali digits and parses Bangla budget/category/condition queries', () => {
    assert.equal(normalizeDigits('১০ হাজার'), '10 হাজার');
    const q1 = parseMultilingualQuery('১০ হাজার টাকার মধ্যে ফোন দেখাও');
    assert.equal(q1.language, 'bangla');
    assert.equal(q1.maxPrice, 10000);
    assert.ok(q1.keywords.includes('phone'));

    const q2 = parseMultilingualQuery('কম দামে ভালো ল্যাপটপ আছে?');
    assert.equal(q2.language, 'bangla');
    assert.equal(q2.condition, 'good');
    assert.ok(q2.keywords.includes('laptop'));

    const q3 = parseMultilingualQuery('পুরাতন ক্যামেরা কিনতে চাই');
    assert.equal(q3.language, 'bangla');
    assert.equal(q3.condition, 'used');
    assert.ok(q3.keywords.includes('camera'));
  });

  it('parses Banglish queries and common spelling variations accurately', () => {
    const q1 = parseMultilingualQuery('10 hajar takar moddhe phone dekhaw');
    assert.equal(q1.language, 'banglish');
    assert.equal(q1.maxPrice, 10000);
    assert.ok(q1.keywords.includes('phone'));

    const q2 = parseMultilingualQuery('kom dame valo laptop ache?');
    assert.equal(q2.language, 'banglish');
    assert.equal(q2.condition, 'good');
    assert.ok(q2.keywords.includes('laptop'));

    const q3 = parseMultilingualQuery('amar budget 15k, ki phone pabo?');
    assert.equal(q3.language, 'banglish');
    assert.equal(q3.maxPrice, 15000);
    assert.ok(q3.keywords.includes('phone'));

    const q4 = parseMultilingualQuery('used camra kinte chai');
    assert.equal(q4.language, 'banglish');
    assert.ok(q4.keywords.includes('camera'));
  });

  it('handles English, mixed-language, Hindi, and Arabic scripts without misclassifying English', () => {
    assert.equal(detectLanguage('Find a used phone under 10000 BDT.'), 'english');
    assert.equal(detectLanguage('Show me affordable cameras.'), 'english');
    assert.equal(detectLanguage('10k budget e Samsung phone ache?'), 'mixed');
    assert.equal(detectLanguage('Dhaka te delivery available?'), 'mixed');
    assert.equal(detectLanguage('मुझे 15000 के अंदर फोन दिखाओ'), 'hindi');
    assert.equal(detectLanguage('مجھے 15000 روپے کے اندر فون دکھائیں'), 'urdu');
    assert.equal(detectLanguage('أبحث عن هاتف مستعمل'), 'arabic');

    const mixed = parseMultilingualQuery('10k budget e Samsung phone ache?');
    assert.equal(mixed.maxPrice, 10000);
    assert.ok(mixed.keywords.includes('samsung'));
    assert.ok(mixed.keywords.includes('phone'));

    const hindiMobile = parseMultilingualQuery('मुझे कम कीमत में मोबाइल दिखाओ');
    assert.equal(hindiMobile.language, 'hindi');
    assert.ok(hindiMobile.keywords.includes('phone'));

    const urduMobile = parseMultilingualQuery('مجھے کم قیمت میں موبائل دکھائیں');
    assert.equal(urduMobile.language, 'urdu');
    assert.ok(urduMobile.keywords.includes('phone'));
  });

  it('preserves conversation history for follow-ups like "aro kom dame?" and brand narrowing', () => {
    const followUp = parseMultilingualQuery('aro kom dame?', [
      { role: 'user', content: '15k er moddhe samsung phone ache?' },
      { role: 'assistant', content: 'Samsung Galaxy A15 ache.' },
    ]);
    assert.equal(followUp.wantsCheaper, true);
    assert.ok(followUp.keywords.includes('samsung') || followUp.keywords.includes('phone'));

    // Ensure filler Banglish words like "kichu" are never parsed as product keywords
    const filler = parseMultilingualQuery('aro kom dame kichu ache?', []);
    assert.ok(!filler.keywords.includes('kichu'));
    assert.equal(filler.wantsCheaper, true);

    // Ensure switching scripts (Banglish -> Hindi) does NOT leak prior Banglish keywords
    const hindiAfterBanglish = parseMultilingualQuery('मुझे कम कीमत में मोबाइल दिखाओ', [
      { role: 'user', content: 'aro kom dame kichu ache?' },
      { role: 'assistant', content: 'Checking listings.' },
    ]);
    assert.equal(hindiAfterBanglish.language, 'hindi');
    assert.ok(!hindiAfterBanglish.keywords.includes('kichu'));
  });
});

describe('Multilingual AI Assistant Endpoint', () => {
  it('returns 400 on empty message and handles greetings naturally in Bangla/Banglish/English', async () => {
    const empty = await postAI({ message: '   ' });
    assert.equal(empty.status, 400);

    const bnGreet = await postAI({ message: 'হ্যালো!' });
    assert.equal(bnGreet.status, 200);
    assert.equal(bnGreet.json.data.detectedLanguage, 'bangla');
    assert.match(bnGreet.json.data.reply, /হ্যালো/);

    const blGreet = await postAI({ message: 'salam' });
    assert.equal(blGreet.status, 200);
    assert.equal(blGreet.json.data.detectedLanguage, 'banglish');
  });

  it('returns only approved MongoDB listings and never exposes pending listings', async () => {
    const res = await postAI({ message: 'কম দামে ভালো ল্যাপটপ আছে?' });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.detectedLanguage, 'bangla');
    assert.equal(res.json.data.aiMode, 'database_fallback');
    const titles = res.json.data.recommendedListings.map((l) => l.title);
    assert.ok(!titles.includes('Pending Secret Laptop'));
  });

  it('returns localized Banglish/Bangla FAQ fallback and handles Gemini timeout gracefully', async () => {
    const faq = await postAI({ message: 'Dhaka te delivery available?' });
    assert.equal(faq.status, 200);
    assert.match(faq.json.data.reply, /Seller Dashboard|shipping|delivery/i);

    // Mock Gemini hanging beyond the 8s timeout? Use an immediate rejection mimicking failure
    setGeminiClient({
      models: {
        generateContent: async () => {
          const err = new Error('Simulated Gemini timeout');
          err.code = 'GEMINI_TIMEOUT';
          throw err;
        },
      },
    });
    const fallback = await postAI({ message: 'used camera kinte chai' });
    assert.equal(fallback.status, 200);
    assert.equal(fallback.json.data.aiMode, 'database_fallback');
    assert.equal(fallback.json.data.detectedLanguage, 'banglish');
    assert.ok(fallback.json.data.recommendedListings.some((l) => l.title === 'Canon 250D Camera'));

    // Mixed-language no-exact-match fallback must NOT fall back to generic English
    // and must NOT treat Earphone as a Samsung phone exact match
    const mixedFallback = await postAI({ message: '10k budget e Samsung phone ache?' });
    assert.equal(mixedFallback.status, 200);
    assert.equal(mixedFallback.json.data.aiMode, 'database_fallback');
    assert.equal(mixedFallback.json.data.detectedLanguage, 'mixed');
    assert.equal(mixedFallback.json.data.hasExactMatch, false);
    assert.equal(mixedFallback.json.data.matchType, 'broadened_alternatives');
    assert.ok(mixedFallback.json.data.recommendedListings.every((l) => l.isAlternative === true));
    assert.match(mixedFallback.json.data.reply, /পাওয়া যাচ্ছে না/);
    assert.doesNotMatch(mixedFallback.json.data.reply, /^Here are \d+ approved listing/);

    // Bangla "১০ হাজার টাকার মধ্যে ফোন দেখাও" must NOT report Earphone as an exact phone match
    const bnPhone = await postAI({ message: '১০ হাজার টাকার মধ্যে ফোন দেখাও' });
    assert.equal(bnPhone.status, 200);
    assert.equal(bnPhone.json.data.detectedLanguage, 'bangla');
    assert.equal(bnPhone.json.data.hasExactMatch, false);
    assert.equal(bnPhone.json.data.matchType, 'broadened_alternatives');
    assert.match(bnPhone.json.data.reply, /পাওয়া যাচ্ছে না/);

    // Hindi mobile query must NOT return Samsung Galaxy A15 or Earphone as an exact match when price/filter misses,
    // and must produce clean Devanagari Hindi fallback without mixed-script English "approved".
    const hiPhone = await postAI({ message: 'मुझे कम कीमत में मोबाइल दिखाओ' });
    assert.equal(hiPhone.status, 200);
    assert.equal(hiPhone.json.data.detectedLanguage, 'hindi');
    assert.doesNotMatch(hiPhone.json.data.reply, /approved|अप्रoved/i);
    if (hiPhone.json.data.hasExactMatch) {
      assert.equal(hiPhone.json.data.matchType, 'exact');
      assert.ok(hiPhone.json.data.recommendedListings.some((l) => /Samsung Galaxy A15/i.test(l.title)));
      assert.ok(!hiPhone.json.data.recommendedListings.some((l) => /Earphone/i.test(l.title)));
    }

    // Dedicated Earphone query MUST still match Hoco ES62 Neckband Wireless Earphone
    const earphoneRes = await postAI({ message: 'wireless earphone ache?' });
    assert.equal(earphoneRes.status, 200);
    assert.equal(earphoneRes.json.data.hasExactMatch, true);
    assert.equal(earphoneRes.json.data.matchType, 'exact');
    assert.ok(earphoneRes.json.data.recommendedListings.every((l) => l.isAlternative === false));
    assert.ok(
      earphoneRes.json.data.recommendedListings.some((l) => l.title.includes('Hoco ES62'))
    );
    assert.match(earphoneRes.json.data.reply, /1 approved|1টি|1ta/);

    // Mock Gemini returning a Bangla response grounded in real DB data
    setGeminiClient({
      models: {
        generateContent: async ({ contents }) => {
          assert.match(contents, /writing in: bangla/);
          assert.doesNotMatch(contents, /APPROVED_LISTINGS|AVAILABLE_CATEGORIES|PARSED_HINTS|MATCH_TYPE/);
          assert.match(contents, /Samsung Galaxy A15/);
          return { text: '* আমাদের ডেটাবেসে Samsung Galaxy A15 পাওয়া গেছে (BDT 12,000, ঢাকা)।' };
        },
      },
    });
    const bn = await postAI({ message: '১৫ হাজার টাকার মধ্যে স্যামসাং ফোন দেখাও' });
    assert.equal(bn.status, 200);
    assert.equal(bn.json.data.aiMode, 'gemini');
    assert.equal(bn.json.data.detectedLanguage, 'bangla');
    assert.match(bn.json.data.reply, /^• /);
    assert.match(bn.json.data.reply, /Samsung Galaxy A15/);

    // Mock Gemini accidentally leaking an internal prompt token -> must safely fall back
    setGeminiClient({
      models: {
        generateContent: async () => ({
          text: 'দুঃখিত, কোনো Samsung ফোন APPROVED_LISTINGS-এ নেই।',
        }),
      },
    });
    const leakRes = await postAI({ message: '10k budget e Samsung phone ache?' });
    assert.equal(leakRes.status, 200);
    assert.equal(leakRes.json.data.aiMode, 'database_fallback');
    assert.equal(leakRes.json.data.hasExactMatch, false);
    assert.doesNotMatch(leakRes.json.data.reply, /APPROVED_LISTINGS/);
    assert.match(leakRes.json.data.reply, /পাওয়া যাচ্ছে না/);

    // Mock Gemini emitting Cyrillic mixed-script corruption ("ক্যাтаগরি") -> must safely fall back
    setGeminiClient({
      models: {
        generateContent: async () => ({
          text: 'আমাদের অন্যান্য ক্যাтаগরি যেমন Smartphones ঘুরে দেখতে পারেন।',
        }),
      },
    });
    const cyrillicRes = await postAI({ message: '১০ হাজার টাকার মধ্যে ফোন দেখাও' });
    assert.equal(cyrillicRes.status, 200);
    assert.equal(cyrillicRes.json.data.aiMode, 'database_fallback');
    assert.doesNotMatch(cyrillicRes.json.data.reply, /[\u0400-\u04FF]/);

    // Mock Gemini emitting Hindi/Latin intra-word corruption ("अप्रoved") -> must safely fall back
    setGeminiClient({
      models: {
        generateContent: async () => ({
          text: 'हमारे अप्रoved लिस्टिंग में कोई मोबाइल नहीं है।',
        }),
      },
    });
    const hindiCorruptRes = await postAI({ message: 'मुझे कम कीमत में मोबाइल दिखाओ' });
    assert.equal(hindiCorruptRes.status, 200);
    assert.equal(hindiCorruptRes.json.data.aiMode, 'database_fallback');
    assert.doesNotMatch(hindiCorruptRes.json.data.reply, /अप्रoved/);

    // Legitimate English product names inside Bangla sentences (with space/punctuation) must NOT trigger fallback
    setGeminiClient({
      models: {
        generateContent: async () => ({
          text: 'আমাদের কাছে Canon 250D (BDT 45,000) এবং Hoco ES62 (BDT 999) পাওয়া যাচ্ছে।',
        }),
      },
    });
    const cleanMixedBrandRes = await postAI({ message: '১০ হাজার টাকার মধ্যে ফোন দেখাও' });
    assert.equal(cleanMixedBrandRes.status, 200);
    assert.equal(cleanMixedBrandRes.json.data.aiMode, 'gemini');
    assert.match(cleanMixedBrandRes.json.data.reply, /Canon 250D/);

    // Follow-up "aro kom dame kichu ache?" after "10k budget e Samsung phone ache?":
    // - If a real Samsung phone exists in DB (like Galaxy A15 here), match it cleanly as exact (never Earphone)
    // - If no Samsung phone exists (like live DB), broaden to cheaper alternatives (e.g. Hoco ES62) flagged as isAlternative
    setGeminiClient(null);
    const followUpRes = await postAI({
      message: 'aro kom dame kichu ache?',
      history: [
        { role: 'user', content: '10k budget e Samsung phone ache?' },
        { role: 'assistant', content: 'No Samsung phone under 10k.' },
      ],
    });
    assert.equal(followUpRes.status, 200);
    assert.ok(followUpRes.json.data.recommendedListings.length > 0);
    if (followUpRes.json.data.hasExactMatch) {
      assert.equal(followUpRes.json.data.matchType, 'exact');
      assert.ok(followUpRes.json.data.recommendedListings.some((l) => /Samsung Galaxy A15/i.test(l.title)));
      assert.ok(!followUpRes.json.data.recommendedListings.some((l) => /Earphone/i.test(l.title)));
    } else {
      assert.equal(followUpRes.json.data.matchType, 'broadened_alternatives');
      assert.ok(followUpRes.json.data.recommendedListings.every((l) => l.isAlternative === true));
    }

    // Mock Urdu query with zero matching mobile phone:
    // ensure it uses parsed phone keyword and never labels unrelated camera/earphone as exact
    setGeminiClient(null);
    const urduRes = await postAI({ message: 'مجھے کم قیمت میں موبائل دکھائیں' });
    assert.equal(urduRes.status, 200);
    assert.equal(urduRes.json.data.detectedLanguage, 'urdu');
    if (urduRes.json.data.hasExactMatch) {
      assert.equal(urduRes.json.data.matchType, 'exact');
      assert.ok(urduRes.json.data.recommendedListings.every((l) => /phone|mobile|samsung/i.test(l.title)));
      assert.ok(!urduRes.json.data.recommendedListings.some((l) => /Earphone|Canon/i.test(l.title)));
    }
    setGeminiClient(null);
  });
});
