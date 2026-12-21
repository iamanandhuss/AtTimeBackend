import { createWorker } from 'tesseract.js';

const IGNORE_ITEM_KEYWORDS =
  /\b(subtotal|sub total|grand total|net total|net amount|total payable|amount payable|total|gst|cgst|sgst|igst|tax|discount|round off|balance|cash|upi|change|invoice|bill no|bill date|date|time|phone|mob|mobile|tel|customer|name|thank you|visit again|gstin)\b/i;

export function normalizeCustomerCode(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  return clean;
}

export function extractCustomerCodeFromText(text) {
  const str = String(text || '').trim();
  if (!str) return '';

  const explicit = str.match(
    /(?:cust(?:omer)?[\s_-]*(?:id|code)?|cid)\s*[:#=-]?\s*([A-Za-z0-9_-]{2,20})/i
  );
  if (explicit) return normalizeCustomerCode(explicit[1]);

  // Single short token like "C101", "CUST101", "1042"
  if (/^[A-Za-z0-9_-]{2,16}$/.test(str) && /\d/.test(str)) {
    return normalizeCustomerCode(str);
  }

  const firstLine = str.split(/\r?\n/)[0]?.trim() || '';
  if (/^[A-Za-z]{1,6}[-_]?\d{1,8}$/.test(firstLine)) {
    return normalizeCustomerCode(firstLine);
  }

  return '';
}

function parseAmountToken(token) {
  const num = Number(String(token || '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function parseBillText(rawText, caption = '') {
  const combined = [caption, rawText].filter(Boolean).join('\n');
  const lines = combined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let customerCode = extractCustomerCodeFromText(caption) || extractCustomerCodeFromText(rawText);

  // Phone detection
  const phoneMatch = combined.match(/(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9})/);
  const customerPhone = phoneMatch
    ? `+91 ${phoneMatch[1].replace(/\D/g, '').slice(0, 5)} ${phoneMatch[1].replace(/\D/g, '').slice(5)}`
    : '';

  // Bill / Invoice number
  const billMatch = combined.match(/(?:bill|inv(?:oice)?|order)\s*(?:no|num|#|:)?\s*[:#-]?\s*([A-Z0-9-]{2,14})/i);
  const billNumber = billMatch ? billMatch[1].trim() : '';

  // Customer Name (single-line match so it never bleeds into the next line)
  let customerName = '';
  const nameMatch = combined.match(
    /(?:customer\s*name|cust\s*name|bill\s*to|name|customer|to)\s*[:\-]\s*([A-Za-z][A-Za-z. ]{1,40})/i
  );
  if (nameMatch) {
    customerName = nameMatch[1].replace(/\s+/g, ' ').trim();
  }

  // Payment method
  const isCod = /\b(cod|cash on delivery|unpaid|due|to pay)\b/i.test(combined);
  const paymentMethod = isCod ? 'Cash on Delivery' : 'Paid Online';

  // Total Amount detection (prefer bottom-most Grand Total / Net Amount / Total)
  let totalAmount = 0;
  for (const line of lines) {
    if (/(grand\s*total|net\s*(?:amount|payable|total)|bill\s*amount|total\s*payable|amount\s*due|\btotal\b)/i.test(line)) {
      const nums = line.match(/(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)/gi);
      if (nums && nums.length > 0) {
        const lastVal = parseAmountToken(nums[nums.length - 1]);
        if (lastVal > 0) totalAmount = lastVal;
      }
    }
  }

  // Items extraction
  const items = [];
  for (const line of lines) {
    if (IGNORE_ITEM_KEYWORDS.test(line)) continue;
    if (/^(?:\+?91|phone|mob)/i.test(line)) continue;
    if (/^cust/i.test(line)) continue;

    // Pattern A: "Item Name  x2  ₹320" or "Item Name 2 320.00"
    const pA = line.match(
      /^(.{2,45}?)\s+(?:x|\*|qty[:\s]*)?(\d{1,3})\s*(?:pcs|nos|kg|g|ml|l)?\s+(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
    );
    if (pA) {
      const name = pA[1].replace(/[-–•]+$/, '').trim();
      const qty = Math.max(1, parseInt(pA[2], 10));
      const price = parseAmountToken(pA[3]);
      if (name.length >= 2 && /[a-zA-Z]/.test(name)) {
        items.push({ name, quantity: qty, price });
        continue;
      }
    }

    // Pattern B: "2 x Item Name - 320"
    const pB = line.match(
      /^(\d{1,3})\s*(?:x|\*)\s+(.{2,45}?)\s+(?:[-–@:]?\s*)?(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
    );
    if (pB) {
      const qty = Math.max(1, parseInt(pB[1], 10));
      const name = pB[2].trim();
      const price = parseAmountToken(pB[3]);
      if (name.length >= 2 && /[a-zA-Z]/.test(name)) {
        items.push({ name, quantity: qty, price });
        continue;
      }
    }

    // Pattern C: "Item Name - ₹450"
    const pC = line.match(/^([A-Za-z].{2,45}?)\s+(?:[-–:]\s*)?(?:₹|rs\.?|inr)\s*(\d[\d,]*(?:\.\d{1,2})?)$/i);
    if (pC) {
      const name = pC[1].trim();
      const price = parseAmountToken(pC[2]);
      if (name.length >= 2) {
        items.push({ name, quantity: 1, price });
      }
    }
  }

  if (!totalAmount && items.length > 0) {
    totalAmount = items.reduce((sum, item) => sum + Number(item.price || 0), 0);
  }

  // Fallback: largest currency figure in text if still 0
  if (!totalAmount) {
    const currencyMatches = combined.match(/(?:₹|rs\.?|inr)\s*(\d[\d,]*(?:\.\d{1,2})?)/gi) || [];
    const vals = currencyMatches.map(parseAmountToken).filter((v) => v > 0 && v < 1000000);
    if (vals.length > 0) totalAmount = Math.max(...vals);
  }

  return {
    customerCode,
    customerName,
    customerPhone,
    billNumber,
    items,
    totalAmount,
    paymentMethod,
    rawText: rawText || combined,
  };
}

async function parseBillWithGemini(imageBuffer, mimeType, caption = '') {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !imageBuffer) return null;

  try {
    const prompt = `Extract structured invoice/bill slip data from this image${caption ? ` (admin note/caption: "${caption}")` : ''}.
Return ONLY valid JSON with these exact keys:
{
  "customerCode": string (from caption or bill Customer ID, uppercase, or ""),
  "customerName": string (or ""),
  "customerPhone": string (or ""),
  "billNumber": string (or ""),
  "items": [{"name": string, "quantity": number, "price": number}],
  "totalAmount": number,
  "paymentMethod": "Paid Online" | "Cash on Delivery"
}`;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                {
                  inline_data: {
                    mime_type: mimeType || 'image/jpeg',
                    data: imageBuffer.toString('base64'),
                  },
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!res.ok) return null;
    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    const parsed = JSON.parse(text);
    return {
      customerCode: normalizeCustomerCode(parsed.customerCode || extractCustomerCodeFromText(caption)),
      customerName: String(parsed.customerName || '').trim(),
      customerPhone: String(parsed.customerPhone || '').trim(),
      billNumber: String(parsed.billNumber || '').trim(),
      items: Array.isArray(parsed.items)
        ? parsed.items
            .filter((i) => i?.name)
            .map((i) => ({
              name: String(i.name).trim(),
              quantity: Math.max(1, Number(i.quantity || 1)),
              price: Number(i.price || 0),
            }))
        : [],
      totalAmount: Number(parsed.totalAmount || 0),
      paymentMethod:
        parsed.paymentMethod === 'Cash on Delivery' ? 'Cash on Delivery' : 'Paid Online',
      rawText: text,
    };
  } catch {
    return null;
  }
}

export async function parseBillSlip({ imageBuffer = null, mimeType = 'image/jpeg', rawText = '', caption = '' }) {
  if (imageBuffer) {
    const geminiResult = await parseBillWithGemini(imageBuffer, mimeType, caption);
    if (geminiResult && (geminiResult.totalAmount > 0 || geminiResult.items.length > 0)) {
      return geminiResult;
    }

    // Local OCR fallback via Tesseract.js (isolated worker with errorHandler so bad images never crash Express)
    let worker = null;
    try {
      worker = await createWorker('eng', 1, {
        errorHandler: (err) => {
          console.warn('[Bill OCR Worker Warning]', err);
        },
      });
      const { data } = await worker.recognize(imageBuffer);
      const ocrText = data?.text || '';
      return parseBillText(ocrText, caption);
    } catch (err) {
      console.warn('[Bill OCR Warning]', err?.message || err);
      return parseBillText(rawText, caption);
    } finally {
      if (worker) {
        await worker.terminate().catch(() => {});
      }
    }
  }

  return parseBillText(rawText, caption);
}
