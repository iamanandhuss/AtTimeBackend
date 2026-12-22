import sharp from 'sharp';
import { createWorker, PSM } from 'tesseract.js';

const IGNORE_ITEM_KEYWORDS =
  /\b(subtotal|sub\s*total|grand\s*total|net\s*total|net\s*amount|total\s*payable|amount\s*payable|total\s*items|amount\s*received|balance\s*amount|your\s*savings|savings|sings|sine|total|gst|cgst|sgst|igst|ugst|tax|discount|round\s*off|balance|cash\s*bill|cash|upi|change|invoice|bill\s*no|bill\s*date|date|time|phone|mob|mobile|tel|patient|doctor|customer|items?\s*name|rack|mrp|mfr|batch|exp|qty|rate|amount|declaration|free\s*home\s*delivery|debit|credit|cards|branch|pharmacist|chk\.?\s*by|thank\s*you|visit\s*again|gstin|product'?s?\s*name)\b/i;

const FOOTER_STOP_KEYWORDS =
  /\b(your\s*savings|savings|sings|sine|cgst|sgst|igst|ugst|total\s*items|amount\s*received|balance\s*amount|grand\s*total|declaration|free\s*home|pharmacist|branch)\b/i;

export function normalizeCustomerCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
}

export function extractCustomerCodeFromText(text) {
  const str = String(text || '').trim();
  if (!str) return '';

  const explicit = str.match(
    /(?:cust(?:omer)?[\s_-]*(?:id|code)?|cid)\s*[:#=-]?\s*([A-Za-z0-9_-]{2,20})/i
  );
  if (explicit) return normalizeCustomerCode(explicit[1]);

  if (/^[A-Za-z0-9_-]{2,16}$/.test(str) && /\d/.test(str)) {
    return normalizeCustomerCode(str);
  }

  const firstLine = str.split(/\r?\n/)[0]?.trim() || '';
  if (/^[A-Za-z]{1,6}[-_]?\d{1,8}$/.test(firstLine)) {
    return normalizeCustomerCode(firstLine);
  }

  return '';
}

function parseAmountToken(token, { allowZero = false } = {}) {
  const cleaned = String(token || '').replace(/[^0-9.]/g, '');
  if (!cleaned || !/\d/.test(cleaned)) return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;
  if (!allowZero && num <= 0) return 0;
  return Number(num.toFixed(2));
}

function parseLastAmountOnLine(line, { allowZero = false } = {}) {
  const nums = String(line || '').match(/(?:₹|rs\.?|inr)?\s*-?\d[\d,]*(?:\.\d{1,2})?/gi);
  if (!nums || nums.length === 0) return null;
  for (let i = nums.length - 1; i >= 0; i -= 1) {
    const val = parseAmountToken(nums[i], { allowZero });
    if (allowZero || val > 0) return val;
  }
  return null;
}

function cleanCustomerName(raw) {
  if (!raw) return '';
  let name = String(raw)
    .split(/\b(?:doctor|dr\.?|date|time|phone|mob(?:ile)?|tel|bill\s*no|cash\s*bill)\b/i)[0]
    .replace(/^[:;\-|=.\s(<>]+/, '')
    .replace(/[)\]}>®©£*|~_@]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Reject heavily garbled OCR noise (e.g. contains @, >, <, =, or starts with digits)
  if (/[@<>=]/.test(name)) return '';
  name = name.replace(/^[^A-Za-z]+\s*/, '').replace(/\s+[^A-Za-z0-9]+$/, '').trim();
  if (!/[A-Za-z]{2,}/.test(name)) return '';
  if (/^(?:doctor|cash\s*bill|patient|customer|name)$/i.test(name)) return '';
  return name.slice(0, 60);
}

export function extractCustomerName(text, headerText = '') {
  const sources = [headerText, text].filter(Boolean);
  for (const src of sources) {
    const lines = src.split(/\r?\n/);
    for (const line of lines) {
      const patientMatch = line.match(
        /(?:patient(?:\s*name)?|customer\s*name|cust\s*name|bill\s*to)\s*[:;\-=]?\s+(.+)$/i
      );
      if (patientMatch) {
        const cleaned = cleanCustomerName(patientMatch[1]);
        if (cleaned) return cleaned;
      }

      const colonNameMatch = line.match(/(?:name|customer|to)\s*[:;\-]\s*(.+)$/i);
      if (colonNameMatch) {
        const cleaned = cleanCustomerName(colonNameMatch[1]);
        if (cleaned) return cleaned;
      }
    }
  }
  return '';
}

function normalizeTimeValue(raw) {
  if (!raw) return '';
  const m = String(raw).match(/(\d{1,2})[:.](\d{2})(?::(\d{2}))?\s*([AP]M)?/i);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh > 23 || mm > 59) return '';
  const base = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  return m[4] ? `${base} ${m[4].toUpperCase()}` : base;
}

function normalizeDateValue(raw) {
  if (!raw) return '';
  const clean = String(raw).trim();
  const full = clean.match(
    /\b(\d{1,2}[-/.]\d{1,2}[-/.](?:20\d{2}|\d{2})|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+20\d{2})\b/
  );
  if (!full) return '';
  return full[1].replace(/\./g, '-');
}

export function extractDateAndTime(text, headerText = '') {
  const lines = String(text || '').split(/\r?\n/);
  const headerTopLines = lines.slice(0, Math.min(8, lines.length)).join('\n');
  const searchPool = [headerText, headerTopLines, text].filter(Boolean);

  let billDate = '';
  let billTime = '';

  for (const src of searchPool) {
    if (!billDate) {
      const labeledDate = src.match(
        /(?:bill\s*date|inv(?:oice)?\s*date|\bdate)\s*[:;\-=]?\s*([0-9]{1,4}[-/.][0-9A-Za-z]{1,9}[-/.][0-9]{2,4}|[0-9]{1,2}\s+[A-Za-z]{3,9}\s+20\d{2})/i
      );
      if (labeledDate) {
        billDate = normalizeDateValue(labeledDate[1]);
      }
    }

    if (!billTime) {
      const labeledTime = src.match(
        /(?:\btime|tme)\s*[:;\-=]?\s*(\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[AP]M)?)/i
      );
      if (labeledTime) {
        billTime = normalizeTimeValue(labeledTime[1]);
      }
    }
  }

  // Fallback for 4-digit-year dates strictly in the top header area (never match table Exp MM-YY)
  if (!billDate) {
    const headerZone = [headerText, headerTopLines].filter(Boolean).join('\n');
    const yearDate = headerZone.match(/\b(\d{1,2}[-/.]\d{1,2}[-/.]20\d{2}|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2})\b/);
    if (yearDate) {
      billDate = normalizeDateValue(yearDate[1]);
    }
  }

  return { billDate, billTime };
}

function cleanItemName(raw) {
  return String(raw || '')
    .replace(/^[|[\](){}*•\-–:\s]+/, '')
    .replace(/[|[\](){}*•\-–:\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingRack(name) {
  // Pharmacy racks look like "FM3", "P4", "A12", "R1" before an actual product name
  return String(name || '').replace(/^(?:[A-Z]{1,3}\d{1,3}[A-Z]?)\s+(?=[A-Z]{2,})/i, '').trim();
}

function parsePharmacyItemLine(line) {
  const cleanLine = String(line || '').trim();
  if (!cleanLine || IGNORE_ITEM_KEYWORDS.test(cleanLine)) return null;

  // Format 1: [Rack] <Item Name> <MRP> <MFR> <Batch> <Exp MM-YY> <Qty> <Rate> <Amount>
  const fullPharma = cleanLine.match(
    /^(.{3,55}?)\s+\d{1,4}\.\d{1,2}\s+[A-Za-z][A-Za-z0-9.\s]{1,14}\s+[A-Za-z0-9_-]{3,14}\s+\d{2}[-/]\d{2}\s+(\d{1,3})\s+\d{1,4}\.\d{1,2}\s+(\d{1,6}\.\d{1,2})$/
  );
  if (fullPharma) {
    const name = cleanItemName(stripLeadingRack(fullPharma[1]));
    const quantity = Math.max(1, parseInt(fullPharma[2], 10));
    const price = parseAmountToken(fullPharma[3]);
    if (name.length >= 2 && /[A-Za-z]{2,}/.test(name)) {
      return { name, quantity, price };
    }
  }

  // Format 2: <Item + middle cols> <Exp MM-YY> <Qty> <Rate> <Amount>
  const expAnchored = cleanLine.match(
    /^(.{3,80}?)\s+\d{2}[-/]\d{2}\s+(\d{1,3})\s+\d{1,4}\.\d{1,2}\s+(\d{1,6}\.\d{1,2})$/
  );
  if (expAnchored) {
    const leftPart = expAnchored[1].replace(/\s+\d{1,4}\.\d{1,2}\b.*$/, '').trim();
    const name = cleanItemName(stripLeadingRack(leftPart));
    const quantity = Math.max(1, parseInt(expAnchored[2], 10));
    const price = parseAmountToken(expAnchored[3]);
    if (name.length >= 2 && /[A-Za-z]{2,}/.test(name)) {
      return { name, quantity, price };
    }
  }

  // Format 3: [Rack] <Item Name> <MRP> ... <Qty> <Rate> <Amount>
  const rateAmountAnchored = cleanLine.match(
    /^([A-Za-z0-9'.\s/-]{3,55}?)\s+\d{1,4}\.\d{1,2}\s+.+?\s+(\d{1,3})\s+\d{1,4}\.\d{1,2}\s+(\d{1,6}\.\d{1,2})$/
  );
  if (rateAmountAnchored) {
    const name = cleanItemName(stripLeadingRack(rateAmountAnchored[1]));
    const quantity = Math.max(1, parseInt(rateAmountAnchored[2], 10));
    const price = parseAmountToken(rateAmountAnchored[3]);
    if (name.length >= 2 && /[A-Za-z]{2,}/.test(name)) {
      return { name, quantity, price };
    }
  }

  return null;
}

function parseGenericItemLine(line) {
  if (!line || IGNORE_ITEM_KEYWORDS.test(line)) return null;
  if (/^(?:\+?91|phone|mob|cust)/i.test(line)) return null;

  // Pattern A: "Item Name  x2  ₹320" or "Item Name 2 320.00"
  const pA = line.match(
    /^(.{2,45}?)\s+(?:x|\*|qty[:\s]*)?(\d{1,3})\s*(?:pcs|nos|kg|g|ml|l|tabs?|caps?)?\s+(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
  );
  if (pA) {
    const name = cleanItemName(pA[1]);
    const qty = Math.max(1, parseInt(pA[2], 10));
    const price = parseAmountToken(pA[3]);
    if (name.length >= 2 && /[a-zA-Z]{2,}/.test(name)) {
      return { name, quantity: qty, price };
    }
  }

  // Pattern B: "2 x Item Name - 320"
  const pB = line.match(
    /^(\d{1,3})\s*(?:x|\*)\s+(.{2,45}?)\s+(?:[-–@:]?\s*)?(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
  );
  if (pB) {
    const qty = Math.max(1, parseInt(pB[1], 10));
    const name = cleanItemName(pB[2]);
    const price = parseAmountToken(pB[3]);
    if (name.length >= 2 && /[a-zA-Z]{2,}/.test(name)) {
      return { name, quantity: qty, price };
    }
  }

  // Pattern C: "Item Name - ₹450"
  const pC = line.match(
    /^([A-Za-z].{2,45}?)\s+(?:[-–:]\s*)?(?:₹|rs\.?|inr)\s*(\d[\d,]*(?:\.\d{1,2})?)$/i
  );
  if (pC) {
    const name = cleanItemName(pC[1]);
    const price = parseAmountToken(pC[2]);
    if (name.length >= 2 && /[a-zA-Z]{2,}/.test(name)) {
      return { name, quantity: 1, price };
    }
  }

  return null;
}

function extractFinancials(text, caption = '', items = []) {
  const combined = [caption, text].filter(Boolean).join('\n');
  const lines = combined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let grandTotal = 0;
  let grandTotalRawNums = [];
  let netTotal = 0;
  let plainTotal = 0;
  let balanceAmount = null;
  let amountReceived = null;
  let savingsAmount = 0;

  for (const line of lines) {
    if (/grand\s*total/i.test(line)) {
      const afterLabel = line.split(/grand\s*total\s*[:;\-]?\s*/i).pop() || line;
      const matches = afterLabel.match(/\d[\d,]*(?:\.\d{1,2})?/g) || [];
      grandTotalRawNums = matches.map((t) => parseAmountToken(t)).filter((v) => v > 0);
      // Prefer an explicit decimal currency token (e.g. 47.00) over noisy broken fragments
      const decimalMatches = afterLabel.match(/\d[\d,]*\.\d{1,2}/g) || [];
      if (decimalMatches.length > 0) {
        const val = parseAmountToken(decimalMatches[decimalMatches.length - 1]);
        if (val > 0) grandTotal = val;
      } else {
        const val = parseLastAmountOnLine(afterLabel);
        if (val && val > 0) grandTotal = val;
      }
    } else if (/(net\s*(?:amount|payable|total)|bill\s*amount|total\s*payable|amount\s*due)/i.test(line)) {
      const val = parseLastAmountOnLine(line);
      if (val && val > 0) netTotal = val;
    }

    if (/balance\s*amount/i.test(line)) {
      const m = line.match(/balance\s*amount\s*[:;\-=]?\s*-?\s*([0-9]+(?:[.,][0-9]{1,2})?)/i);
      if (m) {
        const val = parseAmountToken(m[1].replace(',', '.'), { allowZero: true });
        if (Number.isFinite(val)) balanceAmount = val;
      }
    }

    if (/amount\s*received/i.test(line)) {
      const m = line.match(/amount\s*received\s*[:;\-=]?\s*([0-9]+(?:[.,][0-9]{1,2})?)/i);
      if (m) {
        const val = parseAmountToken(m[1].replace(',', '.'), { allowZero: true });
        if (Number.isFinite(val)) amountReceived = val;
      }
    }

    if (/(?:your\s*)?savings/i.test(line)) {
      const m = line.match(/savings\s*[:;\-=]?\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
      if (m) {
        const val = parseAmountToken(m[1]);
        if (val > 0) savingsAmount = val;
      }
    }

    if (
      /\btotal\b/i.test(line) &&
      !/grand\s*total|total\s*items|subtotal|sub\s*total|cgst|sgst|igst/i.test(line)
    ) {
      // On lines containing both "Balance Amount: 47.00 Total: 49.76", grab the number after "Total:"
      const totalSegment = line.match(/\btotal\s*[:;\-=]?\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)/i);
      if (totalSegment) {
        const val = parseAmountToken(totalSegment[1]);
        if (val > 0) plainTotal = val;
      } else {
        const val = parseLastAmountOnLine(line);
        if (val && val > 0) plainTotal = val;
      }
    }
  }

  // If GRAND TOTAL had a broken decimal like "47 -99)" while Balance Amount confirms 47, trust Balance Amount
  if (
    grandTotal > 0 &&
    balanceAmount !== null &&
    balanceAmount > 0 &&
    (amountReceived === null || amountReceived === 0) &&
    grandTotalRawNums.length >= 2 &&
    grandTotalRawNums.some((n) => Math.abs(n - balanceAmount) < 1)
  ) {
    grandTotal = balanceAmount;
  }

  let totalAmount = 0;
  if (grandTotal > 0) {
    totalAmount = grandTotal;
  } else if (netTotal > 0) {
    totalAmount = netTotal;
  } else if (balanceAmount !== null && balanceAmount > 0 && (amountReceived === null || amountReceived === 0)) {
    totalAmount = balanceAmount;
  } else if (plainTotal > 0) {
    if (savingsAmount > 0 && plainTotal > savingsAmount) {
      const afterSavings = Number((plainTotal - savingsAmount).toFixed(2));
      totalAmount =
        balanceAmount !== null && Math.abs(afterSavings - balanceAmount) <= 1
          ? balanceAmount
          : afterSavings;
    } else {
      totalAmount = plainTotal;
    }
  } else if (items.length > 0) {
    totalAmount = Number(
      items.reduce((sum, item) => sum + Number(item.price || 0), 0).toFixed(2)
    );
  }

  if (!totalAmount) {
    const currencyMatches = combined.match(/(?:₹|rs\.?|inr)\s*(\d[\d,]*(?:\.\d{1,2})?)/gi) || [];
    const vals = currencyMatches.map((t) => parseAmountToken(t)).filter((v) => v > 0 && v < 1000000);
    if (vals.length > 0) totalAmount = Math.max(...vals);
  }

  // Payment method detection:
  // Caption overrides > Balance Amount > 0 with Amount Received == 0 > Paid indicators
  const captionPaid = /\b(paid\s*online|paid|upi|gpay|phonepe|prepaid)\b/i.test(caption);
  const captionCod = /\b(cod|cash\s*on\s*delivery|unpaid|to\s*pay|due)\b/i.test(caption);
  const textCod = /\b(cod|cash\s*on\s*delivery|unpaid|to\s*pay)\b/i.test(text);

  let paymentMethod = 'Paid Online';
  if (captionCod) {
    paymentMethod = 'Cash on Delivery';
  } else if (captionPaid) {
    paymentMethod = 'Paid Online';
  } else if (textCod) {
    paymentMethod = 'Cash on Delivery';
  } else if (balanceAmount !== null && balanceAmount > 0 && (amountReceived === null || amountReceived === 0)) {
    paymentMethod = 'Cash on Delivery';
  } else if (amountReceived !== null && amountReceived > 0 && (balanceAmount === null || balanceAmount === 0)) {
    paymentMethod = 'Paid Online';
  }

  return {
    totalAmount,
    amountReceived,
    balanceAmount,
    savingsAmount,
    paymentMethod,
  };
}

export function parseBillText(rawText, caption = '', extra = {}) {
  const combined = [caption, rawText].filter(Boolean).join('\n');
  const lines = combined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const customerCode =
    extractCustomerCodeFromText(caption) || extractCustomerCodeFromText(rawText);

  const phoneMatch = combined.match(/(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9})/);
  const customerPhone = phoneMatch
    ? `+91 ${phoneMatch[1].replace(/\D/g, '').slice(0, 5)} ${phoneMatch[1].replace(/\D/g, '').slice(5)}`
    : '';

  const billMatch = combined.match(
    /(?:bill|inv(?:oice)?|order)\s*(?:no|num|#)\s*[:#-]?\s*([A-Z0-9-]{2,14})/i
  );
  const billNumber = billMatch ? billMatch[1].trim() : '';

  const customerName =
    cleanCustomerName(extra.customerName) || extractCustomerName(rawText, extra.headerText);

  const { billDate: parsedDate, billTime: parsedTime } = extractDateAndTime(
    rawText,
    extra.headerText
  );
  const billDate = extra.billDate || parsedDate || '';
  const billTime = extra.billTime || parsedTime || '';

  const branchMatch =
    combined.match(/\bbranch\s*[:;\-]?\s*([A-Za-z][A-Za-z0-9\s-]{1,24})/i) ||
    combined.match(/debit\s*\/\s*credit\s*cards.{0,22}?[:;\-]\s*([A-Z]{3,20})\b/i);
  const branch = branchMatch
    ? branchMatch[1]
        .split(/\b(?:grand|total|chk|pharmacist|free|date|time)\b/i)[0]
        .replace(/[^A-Za-z0-9\s-]/g, '')
        .trim()
    : '';

  let items = Array.isArray(extra.layoutItems) && extra.layoutItems.length > 0
    ? extra.layoutItems
    : [];

  if (items.length === 0) {
    for (const line of lines) {
      const pharmaItem = parsePharmacyItemLine(line);
      if (pharmaItem) {
        items.push(pharmaItem);
        continue;
      }
      const genericItem = parseGenericItemLine(line);
      if (genericItem) {
        items.push(genericItem);
      }
    }
  }

  const financials = extractFinancials(
    [rawText, extra.footerText].filter(Boolean).join('\n'),
    caption,
    items
  );

  return {
    customerCode,
    customerName,
    customerPhone,
    billNumber,
    billDate,
    billTime,
    branch,
    items,
    totalAmount: financials.totalAmount,
    amountReceived: financials.amountReceived,
    balanceAmount: financials.balanceAmount,
    savingsAmount: financials.savingsAmount,
    paymentMethod: financials.paymentMethod,
    rawText: rawText || combined,
  };
}

function collectWordsFromBlocks(blocks = []) {
  const words = [];
  for (const b of blocks) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        for (const w of l.words || []) {
          if (w.text && w.bbox) {
            words.push({
              text: w.text.trim(),
              conf: Number(w.confidence || 0),
              x0: w.bbox.x0,
              y0: w.bbox.y0,
              x1: w.bbox.x1,
              y1: w.bbox.y1,
              yc: (w.bbox.y0 + w.bbox.y1) / 2,
              xc: (w.bbox.x0 + w.bbox.x1) / 2,
            });
          }
        }
      }
    }
  }
  return words;
}

function clusterWordsByRow(words, rowTolerance) {
  const sorted = [...words].sort((a, b) => a.yc - b.yc || a.x0 - b.x0);
  const rows = [];
  for (const w of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(w.yc - lastRow.yc) <= rowTolerance) {
      lastRow.words.push(w);
      lastRow.yc =
        lastRow.words.reduce((s, item) => s + item.yc, 0) / lastRow.words.length;
    } else {
      rows.push({ yc: w.yc, words: [w] });
    }
  }
  rows.forEach((r) => r.words.sort((a, b) => a.x0 - b.x0));
  return rows;
}

function findPharmacyTableGeometry(words, imgW, imgH) {
  const headerCandidates = words.filter((w) => w.y0 < imgH * 0.45);
  const rows = clusterWordsByRow(headerCandidates, Math.max(18, imgH * 0.018));

  for (const row of rows) {
    const joined = row.words.map((w) => w.text.toLowerCase()).join(' ');
    const hasHeaderCols =
      (/\b(items?|name)\b/.test(joined) && /\b(mrp|mfr|batch|exp|qty|rate|amount|rack)\b/.test(joined)) ||
      (/\b(mfr|batch)\b/.test(joined) && /\b(exp|qty|rate|amount)\b/.test(joined));

    if (!hasHeaderCols) continue;

    const findCol = (re) => row.words.find((w) => re.test(w.text.toLowerCase()));
    const rackW = findCol(/^rack$/);
    const itemsW = findCol(/^items?$/);
    const nameW = findCol(/^name$/);
    const mrpW = findCol(/^mrp$/);
    const mfrW = findCol(/^mfr$/);
    const batchW = findCol(/^batch$/);
    const expW = findCol(/^exp$/);
    const qtyW = findCol(/^(qty|gry|qtv|gy)$/);
    const rateW = findCol(/^(rate|rste)$/);
    const amountW = findCol(/^amount$/);

    // Use matched header words (not stray right-edge artifacts) to compute header bottom & height
    const matchedHeaders = [rackW, itemsW, nameW, mrpW, mfrW, batchW, expW, qtyW, rateW, amountW].filter(Boolean);
    const headerBottomY = Math.max(...matchedHeaders.map((w) => w.y1));
    const headerHeight = Math.max(
      24,
      headerBottomY - Math.min(...matchedHeaders.map((w) => w.y0))
    );

    const footerWords = words.filter(
      (w) => w.y0 > headerBottomY + headerHeight && FOOTER_STOP_KEYWORDS.test(w.text)
    );
    const tableBottomY =
      footerWords.length > 0
        ? Math.min(...footerWords.map((w) => w.y0)) - 6
        : Math.round(imgH * 0.56);

    const itemsStart = rackW
      ? rackW.x1 + Math.round(imgW * 0.012)
      : itemsW
        ? Math.max(0, itemsW.x0 - Math.round(imgW * 0.1))
        : Math.round(imgW * 0.1);
    const itemsEnd =
      (mrpW?.x0 ?? mfrW?.x0 ?? batchW?.x0 ?? Math.round(imgW * 0.42)) -
      Math.round(imgW * 0.01);

    return {
      headerBottomY,
      tableBottomY: Math.max(headerBottomY + headerHeight * 2, tableBottomY),
      headerHeight,
      itemsRange: [Math.max(0, itemsStart), Math.max(itemsStart + 80, itemsEnd)],
      qtyRange: qtyW
        ? [qtyW.x0 - Math.round(imgW * 0.025), qtyW.x1 + Math.round(imgW * 0.03)]
        : [Math.round(imgW * 0.68), Math.round(imgW * 0.76)],
      amountRange: amountW
        ? [amountW.x0 - Math.round(imgW * 0.03), Math.min(imgW, amountW.x1 + Math.round(imgW * 0.03))]
        : [Math.round(imgW * 0.81), Math.round(imgW * 0.93)],
      patientAnchor: words.find((w) => /^patient\b/i.test(w.text) && w.y0 < imgH * 0.3) || null,
      doctorAnchor: words.find((w) => /^doctor\b/i.test(w.text) && w.y0 < imgH * 0.3) || null,
    };
  }

  return null;
}

function extractLayoutItemsFromWords(words, geometry) {
  if (!geometry) return [];
  const bodyWords = words.filter(
    (w) => w.y0 >= geometry.headerBottomY + 2 && w.y1 <= geometry.tableBottomY
  );
  if (bodyWords.length === 0) return [];

  const rows = clusterWordsByRow(bodyWords, Math.max(20, geometry.headerHeight * 0.8));
  const [ix0, ix1] = geometry.itemsRange;
  const [qx0, qx1] = geometry.qtyRange;
  const [ax0, ax1] = geometry.amountRange;

  const items = [];
  for (const row of rows) {
    const fullRowText = row.words.map((w) => w.text).join(' ');
    if (IGNORE_ITEM_KEYWORDS.test(fullRowText)) continue;

    const nameWords = row.words.filter((w) => w.xc >= ix0 && w.xc <= ix1);
    const rawName = cleanItemName(
      nameWords
        .map((w) => w.text)
        .join(' ')
        .replace(/\s+\d{1,4}\.\d{2}$/, '')
    );
    if (!rawName || IGNORE_ITEM_KEYWORDS.test(rawName) || !/[A-Za-z]{2,}/.test(rawName)) {
      continue;
    }

    // Stop if handwritten note below the table sneaks in
    if (/product'?s?\s*name/i.test(rawName)) continue;

    const qtyWords = row.words.filter((w) => w.xc >= qx0 && w.xc <= qx1);
    const qtyDigits = qtyWords.map((w) => w.text).join('').replace(/\D/g, '');
    const quantity = qtyDigits ? Math.max(1, parseInt(qtyDigits, 10)) : 1;

    const amtWords = row.words.filter((w) => w.xc >= ax0 && w.xc <= ax1);
    const amtVal = parseAmountToken(amtWords.map((w) => w.text).join(''));

    // Require at least one numeric column (qty or amount) or strong medicine pattern so random artifacts aren't added
    const looksLikeProduct =
      qtyWords.length > 0 || amtWords.length > 0 || /\b(tab|cap|syp|inj|gel|mg|ml|gm|'s)\b/i.test(rawName);
    if (!looksLikeProduct) continue;

    items.push({
      name: stripLeadingRack(rawName),
      quantity,
      price: amtVal,
    });
  }
  return items;
}

function scoreMedicineNameQuality(name) {
  const clean = String(name || '').trim();
  if (!clean) return -1;
  const alnum = (clean.match(/[A-Za-z0-9]/g) || []).length;
  const pharmaBonus = (clean.match(/\b(TAB|CAP|SYP|MG|ML|15'?S|10'?S|DOLO|PREDMET)\b/gi) || []).length * 4;
  return alnum + pharmaBonus;
}

async function preprocessBillImage(imageBuffer) {
  const rotated = sharp(imageBuffer).rotate();
  const meta = await rotated.metadata();
  const srcW = meta.width || 1024;
  const srcH = meta.height || 550;
  const scale = srcW < 2200 ? Math.min(3, Math.max(1.5, Math.ceil(2800 / srcW))) : 1;
  const targetW = Math.round(srcW * scale);
  const targetH = Math.round(srcH * scale);

  const channelPipeline = (meta.channels || 3) >= 3 ? rotated.extractChannel('red') : rotated.greyscale();
  const fgRaw = await channelPipeline
    .resize(targetW, targetH, { kernel: 'cubic' })
    .raw()
    .toBuffer();

  const bgSmallW = Math.max(32, Math.round(targetW / 12));
  const bgSmallH = Math.max(32, Math.round(targetH / 12));
  const bgRaw = await sharp(fgRaw, { raw: { width: targetW, height: targetH, channels: 1 } })
    .resize(bgSmallW, bgSmallH, { kernel: 'cubic' })
    .blur(5)
    .resize(targetW, targetH, { kernel: 'cubic' })
    .raw()
    .toBuffer();

  const outRaw = Buffer.allocUnsafe(fgRaw.length);
  for (let i = 0; i < fgRaw.length; i += 1) {
    const bg = bgRaw[i] || 1;
    const norm = Math.min(255, (fgRaw[i] / bg) * 245);
    const stretched = ((norm - 165) * 255) / 73;
    outRaw[i] = stretched <= 0 ? 0 : stretched >= 255 ? 255 : stretched | 0;
  }

  const pngBuffer = await sharp(outRaw, {
    raw: { width: targetW, height: targetH, channels: 1 },
  })
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();

  return { pngBuffer, outRaw, width: targetW, height: targetH };
}

async function recognizeCrop(worker, rawBuf, imgW, imgH, box, psm = PSM.SINGLE_BLOCK, whitelist = '') {
  const left = Math.max(0, Math.min(imgW - 10, Math.round(box.left)));
  const top = Math.max(0, Math.min(imgH - 10, Math.round(box.top)));
  const width = Math.max(10, Math.min(imgW - left, Math.round(box.width)));
  const height = Math.max(10, Math.min(imgH - top, Math.round(box.height)));

  const cropBuf = await sharp(rawBuf, { raw: { width: imgW, height: imgH, channels: 1 } })
    .extract({ left, top, width, height })
    .withMetadata({ density: 300 })
    .png()
    .toBuffer();

  await worker.setParameters({
    tessedit_pageseg_mode: psm,
    tessedit_char_whitelist: whitelist,
  });
  const { data } = await worker.recognize(cropBuf);
  return (data?.text || '').trim();
}

async function parseBillWithGemini(imageBuffer, mimeType, caption = '') {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !imageBuffer) return null;

  try {
    const prompt = `Extract structured pharmacy / retail cash bill data from this image${caption ? ` (admin note/caption: "${caption}")` : ''}.
Follow these rules carefully for this Cash Bill format:
- "customerName": read from the "Patient :" field (exclude "Doctor :" label). Ignore handwritten annotation labels like "Customer name".
- "billDate": read the printed bill "Date" in the top-right corner (never confuse item "Exp" dates like 07-30 with billDate). Return "" if cropped/unreadable.
- "billTime": read the printed bill "Time" in the top-right corner (e.g. "16:35").
- "branch": read from "Branch:" in the footer (e.g. "PEYAD"), or "".
- "items": read each line item from the table ("Items Name", "Qty", "Amount"). Use "Items Name" (not Rack, MRP, MFR, Batch, Exp, or Rate) for "name", "Qty" for "quantity", and line "Amount" for "price".
- "totalAmount": MUST be the final payable "GRAND TOTAL" (e.g. 47.00, NOT pre-savings "Total" like 49.76 and NOT "Total Items").
- "paymentMethod": "Cash on Delivery" if "Amount Received" is 0 and "Balance Amount" > 0 (or COD/unpaid), otherwise "Paid Online" unless caption specifies otherwise.
- "customerCode": from caption or Customer ID if present, uppercase, else "".

Return ONLY valid JSON with these exact keys:
{
  "customerCode": string,
  "customerName": string,
  "customerPhone": string,
  "billNumber": string,
  "billDate": string,
  "billTime": string,
  "branch": string,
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
      customerName: cleanCustomerName(parsed.customerName || ''),
      customerPhone: String(parsed.customerPhone || '').trim(),
      billNumber: String(parsed.billNumber || '').trim(),
      billDate: String(parsed.billDate || '').trim(),
      billTime: String(parsed.billTime || '').trim(),
      branch: String(parsed.branch || '').trim(),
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

export async function parseBillSlip({
  imageBuffer = null,
  mimeType = 'image/jpeg',
  rawText = '',
  caption = '',
}) {
  if (imageBuffer) {
    const geminiResult = await parseBillWithGemini(imageBuffer, mimeType, caption);
    if (geminiResult && (geminiResult.totalAmount > 0 || geminiResult.items.length > 0)) {
      return geminiResult;
    }

    // Local OCR fallback via sharp preprocessing + Tesseract.js layout-guided recognition
    let worker = null;
    try {
      const { pngBuffer, outRaw, width, height } = await preprocessBillImage(imageBuffer);
      worker = await createWorker('eng', 1, {
        errorHandler: (err) => {
          console.warn('[Bill OCR Worker Warning]', err);
        },
      });

      const fullRes = await worker.recognize(pngBuffer, {}, { text: true, blocks: true });
      const ocrText = fullRes?.data?.text || '';
      const words = collectWordsFromBlocks(fullRes?.data?.blocks || []);
      const geometry = findPharmacyTableGeometry(words, width, height);

      const layoutItems = extractLayoutItemsFromWords(words, geometry);

      // Targeted header crop for Patient name + top-right Date/Time
      const headerText = await recognizeCrop(
        worker,
        outRaw,
        width,
        height,
        { left: 0, top: 0, width: width * 0.98, height: height * 0.16 },
        PSM.SINGLE_BLOCK
      );

      let bestCustomerName = extractCustomerName(ocrText, headerText);
      if (!bestCustomerName && geometry?.patientAnchor) {
        const pWord = geometry.patientAnchor;
        const stopX = geometry.doctorAnchor ? geometry.doctorAnchor.x0 - 8 : width * 0.48;
        const patientVal = await recognizeCrop(
          worker,
          outRaw,
          width,
          height,
          {
            left: pWord.x1 + 12,
            top: Math.max(0, pWord.y0 - 18),
            width: Math.max(120, stopX - (pWord.x1 + 12)),
            height: Math.max(60, (pWord.y1 - pWord.y0) * 1.8),
          },
          PSM.SINGLE_LINE
        );
        bestCustomerName = cleanCustomerName(patientVal);
      }

      // If table geometry was found, also run an isolated Items Name column pass to avoid column bleed
      if (geometry && layoutItems.length > 0) {
        const [ix0, ix1] = geometry.itemsRange;
        const colText = await recognizeCrop(
          worker,
          outRaw,
          width,
          height,
          {
            left: ix0,
            top: geometry.headerBottomY + 2,
            width: ix1 - ix0,
            height: Math.min(height * 0.35, geometry.tableBottomY - geometry.headerBottomY),
          },
          PSM.SINGLE_BLOCK
        );
        const colLines = colText
          .split(/\r?\n/)
          .map((l) => cleanItemName(stripLeadingRack(l)))
          .filter((l) => l.length >= 3 && /[A-Za-z]{2,}/.test(l) && !IGNORE_ITEM_KEYWORDS.test(l));

        if (colLines.length === layoutItems.length) {
          layoutItems.forEach((item, idx) => {
            if (scoreMedicineNameQuality(colLines[idx]) > scoreMedicineNameQuality(item.name)) {
              item.name = colLines[idx];
            }
          });
        }
      }

      // Footer right totals crop if GRAND TOTAL was missed in full pass
      let footerText = '';
      if (!/grand\s*total\s*[:;\-]?\s*\d/i.test(ocrText)) {
        footerText = await recognizeCrop(
          worker,
          outRaw,
          width,
          height,
          { left: width * 0.55, top: height * 0.58, width: width * 0.45, height: height * 0.42 },
          PSM.SINGLE_BLOCK
        );
      }

      return parseBillText(ocrText, caption, {
        headerText,
        footerText,
        customerName: bestCustomerName,
        layoutItems,
      });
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
