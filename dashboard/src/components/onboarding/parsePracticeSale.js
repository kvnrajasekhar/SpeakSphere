const numberWords = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100, thousand: 1000,
  ఒక: 1, ఒకటి: 1, రెండు: 2, మూడు: 3, నాలుగు: 4, ఐదు: 5, ఆరు: 6, ఏడు: 7, ఎనిమిది: 8, తొమ్మిది: 9, పది: 10, వంద: 100, వందల: 100, వెయ్యి: 1000,
  एक: 1, दो: 2, तीन: 3, चार: 4, पाँच: 5, पांच: 5, छह: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, सौ: 100, हजार: 1000, हज़ार: 1000,
};

// The offline lesson accepts one line item; ambiguous input stays editable instead of inventing a sale.
export function parsePracticeSale(input) {
  let text = input.replace(/[०-९౦-౯]/g, (digit) => String(digit.charCodeAt(0) - (digit <= '९' ? 0x0966 : 0x0c66)));
  if (/-\s*\d/.test(text)) return null;
  const words = Object.keys(numberWords).join('|');
  text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(${words})(?![\\p{L}\\p{N}])`, 'giu'), (word) => String(numberWords[word.toLowerCase()]));
  text = text.replace(/\b(\d+)\s+(1000|100)\b/g, (_, n, scale) => String(Number(n) * Number(scale)))
    .replace(/\b(20|30|40|50)\s+([1-9])\b/g, (_, tens, units) => String(Number(tens) + Number(units)));
  if ((text.match(/\d[\d,]*(?:\.\d+)?/g) || []).length !== 2) return null;
  const quantityMatch = /\b(\d+)\b/.exec(text);
  if (!quantityMatch) return null;
  const money = '(\\d[\\d,]*(?:\\.\\d{1,2})?)(?![\\d.])';
  const amountMatch = new RegExp(`(?:₹|\\binr\\b|\\brs\\.?|\\bfor\\b|\\bat\\b)\\s*${money}|${money}\\s*(?:rupees|रुप|రూపా|cash|upi|नकद|నగదు)`, 'iu').exec(text);
  if (!amountMatch || amountMatch.index <= quantityMatch.index) return null;
  const quantity = Number(quantityMatch[1]);
  const amount = Number((amountMatch[1] || amountMatch[2]).replaceAll(',', ''));
  const itemName = text.slice(quantityMatch.index + quantityMatch[0].length, amountMatch.index)
    .replace(/^\s*(?:x\s+|pieces?\s+of\s+)/i, '').replace(/\s+(?:for|at)\s*$/i, '').trim();
  const payments = [[/\bupi\b|యూపీఐ|यूपीआई/i, 'UPI'], [/cash|నగదు|नकद/i, 'Cash'], [/udhaar|credit|ఉధార|అరువు|उधार/i, 'Udhaar']].filter(([pattern]) => pattern.test(text));
  if (!itemName || !/\p{L}/u.test(itemName) || /\d|\band\b/i.test(itemName) || payments.length !== 1 || quantity < 1 || quantity > 100000 || amount <= 0 || amount > 10000000) return null;
  const total = /\beach\b|\bper\b|ఒక్కొక్క|प्रति/i.test(text) ? Math.round(amount * quantity * 100) / 100 : amount;
  if (!Number.isFinite(total) || total > 10000000) return null;
  return { itemName, quantity, total, payment: payments[0][1] };
}
