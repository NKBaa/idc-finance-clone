import { readFile } from 'node:fs/promises';
import { contracts } from './api.mjs';
const reference = await readFile(new URL('../docs/api.md', import.meta.url), 'utf8');
const missing = contracts().filter(({method,path}) => !reference.includes(`| ${method} | \`${path.slice('/api/v1'.length)}\``) && !reference.includes(`| ${method} | \`${path.slice('/api/v1'.length)}?`));
if (missing.length) throw new Error(`接口缺少文档 ${missing.map(({method,path})=>`${method} ${path}`).join(', ')}`);
console.log('API documentation verified: docs/api.md (served at /api-docs.md)');
