const { createHash } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ITEM_IMAGES = 5;
const MAX_STORED_IMAGE_BYTES = 256 * 1024 * 1024;
const DRAFT_IMAGE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const IMAGE_QUERY_BATCH_SIZE = 500;
const assetPrefix = '/api/portfolio/assets/';
const uploadPrefix = '/api/portfolio/images/';
const snapshotQuery = 'SELECT revision, document FROM portfolio_content WHERE id = 1';
const standardPaths = new Set(['/', '/work-history', '/deli', '/blog', '/sns']);
const sectionLayouts = new Set(['stack', 'two-columns', 'three-columns', 'timeline']);
const itemLayouts = new Set(['card', 'split', 'accent', 'dark', 'skill', 'social']);
const textFormats = new Set(['body', 'label', 'heading', 'list', 'tags', 'callout']);
const imageIdPattern = /^[a-f0-9]{64}$/u;
const builtinNamePattern = /^[a-z\d][a-z\d_.+-]*\.(?:png|jpe?g|gif|webp)$/iu;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

class PortfolioError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validate(condition, message = 'ポートフォリオの入力内容を確認してください。') {
  if (!condition) throw new PortfolioError(400, message);
}

function validateObject(value, fields) {
  validate(value && typeof value === 'object' && !Array.isArray(value));
  validate(Object.keys(value).every(key => fields.includes(key)));
}

function validateArray(value, limit) {
  validate(Array.isArray(value));
  validate(value.length <= limit, '追加できる件数の上限を超えています。');
}

function validateText(value, limit, required = false) {
  validate(
    typeof value === 'string' && value.length <= limit && value.isWellFormed() &&
    (!required || value.trim().length > 0),
    '文字の入力内容が空か、文字数の上限を超えています。',
  );
}

function validateLink(block, pagePath) {
  validate(pagePath === '/deli' || pagePath === '/sns', 'リンクを追加できるのは作品一覧と SNS のページです。');
  validateText(block.label, 200, true);
  validateText(block.href, 2048, true);
  let url;
  try {
    url = new URL(block.href);
  } catch {
    throw new PortfolioError(400, 'リンク先に http または https から始まる URL を入力してください。');
  }
  validate(
    /^https?:\/\/[^/\\]/iu.test(block.href) && !/[\s\\\u0000-\u001f\u007f]/u.test(block.href) &&
    (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password,
    'リンク先に http または https から始まる URL を入力してください。',
  );
}

function validateDocument(document, imageExists, existingImageLimits = new Map()) {
  const ids = new Set();
  const paths = new Set();

  function validateId(id) {
    validate(typeof id === 'string' && /^[a-z\d][a-z\d_-]{0,63}$/iu.test(id) && !ids.has(id));
    ids.add(id);
  }

  function validateImage(image) {
    validateText(image.src, 512);
    validateText(image.alt, 500);
    validate(image.src === '' || imageExists(image.src), '画像を確認してください。必要な場合は添付し直してください。');
  }

  validateObject(document, ['pages']);
  validateArray(document.pages, 60);
  for (const page of document.pages) {
    validateObject(page, ['id', 'path', 'title', 'navLabel', 'subtitle', 'eyebrow', 'image', 'sections']);
    validateId(page.id);
    validate(
      typeof page.path === 'string' && !paths.has(page.path) &&
      (standardPaths.has(page.path) || /^\/pages\/[a-z\d][a-z\d-]{0,63}$/u.test(page.path)),
      'ページのアドレスが無効か、すでに使用されています。',
    );
    paths.add(page.path);
    validateText(page.title, 200, true);
    validateText(page.navLabel, 100, true);
    if (page.subtitle !== undefined) validateText(page.subtitle, 2000);
    if (page.eyebrow !== undefined) validateText(page.eyebrow, 100);
    if (page.image !== undefined) {
      validateObject(page.image, ['src', 'alt']);
      validateImage(page.image);
    }
    validateArray(page.sections, 60);
    for (const section of page.sections) {
      validateObject(section, ['id', 'title', 'layout', 'items']);
      validateId(section.id);
      validateText(section.title, 200);
      validate(sectionLayouts.has(section.layout));
      validateArray(section.items, 100);
      for (const item of section.items) {
        validateObject(item, ['id', 'title', 'layout', 'blocks']);
        validateId(item.id);
        validateText(item.title, 200);
        validate(itemLayouts.has(item.layout));
        validateArray(item.blocks, 80);
        let imageCount = 0;
        for (const block of item.blocks) {
          validate(block && typeof block === 'object');
          validateId(block.id);
          switch (block.type) {
            case 'text':
              validateObject(block, ['id', 'type', 'text', 'format']);
              validateText(block.text, 20_000);
              validate(block.format === undefined || textFormats.has(block.format));
              break;
            case 'image':
              validateObject(block, ['id', 'type', 'src', 'alt']);
              validateImage(block);
              imageCount += 1;
              break;
            case 'link':
              validateObject(block, ['id', 'type', 'href', 'label']);
              validateLink(block, page.path);
              break;
            default:
              throw new PortfolioError(400, '項目の種類を確認してください。');
          }
        }
        const limit = existingImageLimits.get(item.id) ?? MAX_ITEM_IMAGES;
        validate(imageCount <= limit, '画像枠は項目につき5個まで追加できます。');
      }
    }
  }
}

function existingImageLimits(document) {
  const limits = new Map();
  // Saved items over the new limit can keep or remove their existing image frames.
  for (const page of document.pages) {
    for (const section of page.sections) {
      for (const item of section.items) {
        const count = item.blocks.filter(block => block.type === 'image').length;
        if (count > MAX_ITEM_IMAGES) limits.set(item.id, count);
      }
    }
  }
  return limits;
}

function imageSources(document) {
  const sources = new Set();
  for (const page of document.pages) {
    if (page.image) sources.add(page.image.src);
    for (const section of page.sections) {
      for (const item of section.items) {
        for (const block of item.blocks) {
          if (block.type === 'image') sources.add(block.src);
        }
      }
    }
  }
  return sources;
}

function detectImageType(data) {
  if (data.length >= 24 && data.subarray(0, 8).equals(pngSignature)) return 'image/png';
  if (data.length >= 4 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  if (data.length >= 13 && ['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) return 'image/gif';
  if (data.length >= 16 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

function createPortfolioStore(db, { builtinDirectory = join(__dirname, '..', 'src', 'images') } = {}) {
  const defaultDocument = require('./portfolio-default.json');
  const defaultSources = imageSources(defaultDocument);
  const defaultJson = JSON.stringify(defaultDocument);
  const builtinFiles = new Map();
  for (const src of defaultSources) {
    if (!src.startsWith(assetPrefix)) continue;
    const filename = decodeURIComponent(src.slice(assetPrefix.length));
    if (!builtinNamePattern.test(filename) || src !== assetPrefix + encodeURIComponent(filename)) {
      throw new Error('Invalid built-in portfolio image filename.');
    }
    builtinFiles.set(src, filename);
  }
  const builtinNames = new Set(builtinFiles.values());
  validateDocument(defaultDocument, src => builtinFiles.has(src));

  async function getContent() {
    const { revision, document } = await db.get(snapshotQuery) ?? { revision: 0, document: defaultJson };
    return { revision, document: JSON.parse(document) };
  }

  let publishedImages;
  function getPublishedSources(snapshot) {
    if (snapshot?.document == null) return defaultSources;
    if (publishedImages?.document !== snapshot.document) {
      publishedImages = {
        document: snapshot.document,
        sources: imageSources(JSON.parse(snapshot.document)),
      };
    }
    return publishedImages.sources;
  }

  async function validateSave(tx, document, savedDocument) {
    const uploadIds = new Set();
    validateDocument(document, src => {
      if (builtinFiles.has(src)) return true;
      if (!src.startsWith(uploadPrefix)) return false;
      const id = src.slice(uploadPrefix.length);
      if (!imageIdPattern.test(id)) return false;
      uploadIds.add(id);
      return true;
    }, existingImageLimits(savedDocument));

    const ids = [...uploadIds];
    for (let start = 0; start < ids.length; start += IMAGE_QUERY_BATCH_SIZE) {
      const batch = ids.slice(start, start + IMAGE_QUERY_BATCH_SIZE);
      const placeholders = batch.map(() => '?').join(', ');
      const rows = await tx.all(`SELECT id FROM portfolio_images WHERE id IN (${placeholders})`, ...batch);
      validate(rows.length === batch.length, '画像を確認してください。必要な場合は添付し直してください。');
    }
  }

  async function totalImageSize(tx) {
    const { bytes } = await tx.get('SELECT COALESCE(SUM(length(data)), 0) AS bytes FROM portfolio_images');
    return bytes;
  }

  async function pruneExpiredUploads(tx, now) {
    const retained = getPublishedSources(await tx.get(snapshotQuery));
    const expired = await tx.all('SELECT id FROM portfolio_images WHERE last_used_at < ?', now - DRAFT_IMAGE_LIFETIME_MS);
    const ids = expired.map(row => row.id).filter(id => !retained.has(uploadPrefix + id));
    for (let start = 0; start < ids.length; start += IMAGE_QUERY_BATCH_SIZE) {
      const batch = ids.slice(start, start + IMAGE_QUERY_BATCH_SIZE);
      const placeholders = batch.map(() => '?').join(', ');
      await tx.run(`DELETE FROM portfolio_images WHERE id IN (${placeholders})`, ...batch);
    }
  }

  return {
    getContent,

    async saveContent(payload) {
      validateObject(payload, ['revision', 'document']);
      const { revision, document } = payload;
      validate(Number.isSafeInteger(revision) && revision >= 0, '保存する版を確認してください。');
      return db.transaction(async tx => {
        const snapshot = await tx.get(snapshotQuery);
        await validateSave(tx, document, snapshot ? JSON.parse(snapshot.document) : defaultDocument);
        if (!snapshot) {
          await tx.run(`
            INSERT INTO portfolio_content (id, revision, document) VALUES (1, 0, ?)
            ON CONFLICT (id) DO NOTHING
          `, defaultJson);
        }
        const { changes } = await tx.run(`
          UPDATE portfolio_content SET revision = revision + 1, document = ?
          WHERE id = 1 AND revision = ?
        `, JSON.stringify(document), revision);
        if (changes !== 1) {
          throw new PortfolioError(409, '別の画面で更新されています。最新の内容を読み込んでから編集してください。');
        }
        return { revision: revision + 1, document };
      });
    },

    async addImage(data) {
      validate(Buffer.isBuffer(data), '画像データを確認してください。');
      if (data.length > MAX_IMAGE_BYTES) throw new PortfolioError(413, '画像は5MB以下にしてください。');
      const type = detectImageType(data);
      if (!type) throw new PortfolioError(415, 'PNG、JPEG、WebP、GIF の画像を選択してください。');
      const id = createHash('sha256').update(data).digest('hex');
      return db.transaction(async tx => {
        const now = Date.now();
        const { changes } = await tx.run('UPDATE portfolio_images SET last_used_at = ? WHERE id = ?', now, id);
        if (!changes) {
          let bytes = await totalImageSize(tx);
          if (bytes + data.length > MAX_STORED_IMAGE_BYTES) {
            await pruneExpiredUploads(tx, now);
            bytes = await totalImageSize(tx);
          }
          if (bytes + data.length > MAX_STORED_IMAGE_BYTES) {
            throw new PortfolioError(413, '画像保存領域の上限に達しました。');
          }
          await tx.run('INSERT INTO portfolio_images (id, type, data, last_used_at) VALUES (?, ?, ?, ?)', id, type, data, now);
        }
        return { src: uploadPrefix + id };
      });
    },

    async getImage(id, includeUnpublished = false) {
      if (!imageIdPattern.test(id)) return null;
      if (includeUnpublished) {
        return await db.get('SELECT data, type FROM portfolio_images WHERE id = ?', id) ?? null;
      }

      // Read the image and its publication state in one database snapshot.
      const row = await db.get(`
        SELECT image.data, image.type, content.document
        FROM portfolio_images AS image
        LEFT JOIN portfolio_content AS content ON content.id = 1
        WHERE image.id = ?
      `, id);
      if (!row || !getPublishedSources(row).has(uploadPrefix + id)) return null;
      return { data: row.data, type: row.type };
    },

    async getBuiltinImage(filename, includeUnpublished = false) {
      if (!builtinNames.has(filename) ||
          (!includeUnpublished &&
            !getPublishedSources(await db.get(snapshotQuery)).has(assetPrefix + encodeURIComponent(filename)))) {
        return null;
      }
      try {
        const data = await readFile(join(builtinDirectory, filename));
        const type = detectImageType(data);
        return type ? { data, type } : null;
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
  };
}

module.exports = { createPortfolioStore, PortfolioError, MAX_IMAGE_BYTES };
