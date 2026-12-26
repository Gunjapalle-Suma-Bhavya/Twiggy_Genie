import 'dotenv/config';
import { getDb, seedIfEmpty } from './index.js';

const db = getDb();
const result = seedIfEmpty(db, true);
console.log(`Seeded ${result.restaurants} restaurants and ${result.dishes} dishes.`);
