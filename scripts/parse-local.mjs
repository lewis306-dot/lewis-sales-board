// Usage: node scripts/parse-local.mjs <workbook.xlsx> [out.json]
import { readFile, writeFile } from 'node:fs/promises';
import { parseWorkbook } from '../netlify/lib/parse-workbook.mjs';
const [, , inFile, outFile] = process.argv;
const data = await parseWorkbook(await readFile(inFile));
if (outFile) await writeFile(outFile, JSON.stringify(data, null, 1));
console.log(JSON.stringify({ asOf: data.asOf, period: data.period, snap: data.snap, people: data.people.length, house: data.house.length,
  sold: data.sold.length, appts: data.appts.length, visits: data.visits.length, stores: data.stores, today: data.today, warnings: data.warnings }, null, 1));
