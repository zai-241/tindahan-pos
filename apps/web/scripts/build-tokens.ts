// Writes src/design/tokens.generated.css from src/design/tokens.ts.
// Usage: npm run tokens
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderTokensCss } from '../src/design/renderTokens.ts';

const out = fileURLToPath(new URL('../src/design/tokens.generated.css', import.meta.url));
writeFileSync(out, renderTokensCss());
console.log(`wrote ${out}`);
