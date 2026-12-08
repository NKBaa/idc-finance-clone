import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { brotliCompress, constants, gzip as gzipCompress } from 'node:zlib';

const compress = (fn, data, options) => new Promise((resolve, reject) => {
  fn(data, options, (error, result) => error ? reject(error) : resolve(result));
});
const compressors = {
  br: data => compress(brotliCompress, data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
  gzip: data => compress(gzipCompress, data),
};

function encodingFor(header = '', compressible) {
  const weights = new Map(header.toLowerCase().split(',').map(part => {
    const [encoding, ...parameters] = part.trim().split(';');
    const q = parameters.find(value => /^\s*q\s*=/.test(value));
    const weight = q === undefined ? 1 : Number(q.split('=')[1]);
    return [encoding.trim(), weight >= 0 && weight <= 1 ? weight : 0];
  }));
  const wildcard = weights.get('*');
  const br = compressible ? (weights.get('br') ?? wildcard ?? 0) : 0;
  const gz = compressible ? (weights.get('gzip') ?? wildcard ?? 0) : 0;
  const identity = weights.get('identity') ?? (wildcard === 0 ? 0 : undefined);
  if ((identity ?? 0) > Math.max(br, gz)) return 'identity';
  if (br || gz) return br >= gz ? 'br' : 'gzip';
  return identity === 0 ? null : 'identity';
}

export function createStaticAssets({ maxEntries = 96 } = {}) {
  const entries = new Map();
  async function load(file) {
    const { mtimeNs, size, ino } = await stat(file, { bigint: true });
    const version = `${mtimeNs}:${size}:${ino}`;
    let entry = entries.get(file);
    if (entry?.version !== version) {
      entry = {
        version,
        content: readFile(file).then(data => ({
          data,
          hash: createHash('sha256').update(data).digest('base64url'),
        })),
        variants: new Map(),
      };
    }
    // Refresh recency without re-reading files, and share in-flight compression.
    entries.delete(file);
    entries.set(file, entry);
    if (entries.size > maxEntries) entries.delete(entries.keys().next().value);
    try { return { entry, ...await entry.content }; }
    catch (error) {
      if (entries.get(file) === entry) entries.delete(file);
      throw error;
    }
  }

  return {
    read: async file => (await load(file)).data,
    async send(req, res, file, type) {
      const { entry, data, hash } = await load(file);
      const text = type.startsWith('text/');
      const encoding = encodingFor(req.headers['accept-encoding'], text && data.length >= 512);
      res.setHeader('Vary', 'Accept-Encoding');
      if (!encoding) { res.writeHead(406).end(); return; }
      const etag = `W/"${hash}-${encoding}"`;
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      res.setHeader('ETag', etag);
      if ((req.headers['if-none-match'] || '').split(',').some(value => {
        const tag = value.trim();
        return tag === '*' || tag.replace(/^W\//, '') === etag.slice(2);
      })) {
        res.writeHead(304).end();
        return;
      }
      const headers = { 'Content-Type': text ? `${type}; charset=utf-8` : type };
      let body = data;
      if (encoding !== 'identity') {
        if (!entry.variants.has(encoding)) {
          entry.variants.set(encoding, compressors[encoding](data));
        }
        try { body = await entry.variants.get(encoding); }
        catch (error) { entry.variants.delete(encoding); throw error; }
        headers['Content-Encoding'] = encoding;
      }
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers).end(req.method === 'HEAD' ? undefined : body);
    },
  };
}
