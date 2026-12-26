const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { get, query, run } = require('../db');
const { authenticate, requirePermission, logAudit } = require('../middleware/auth');

// Configure multer storage
const uploadsDir = path.join(__dirname, '../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const { randomBytes } = require('node:crypto');
const { execFile } = require('node:child_process');
const convert = require('node:util').promisify(execFile);
const photo = multer({ storage: multer.memoryStorage(), limits: { files: 1, fields: 0, fileSize: 12 * 1024 * 1024 } });
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadsDir,
    filename(req, file, cb) {
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
        'image/gif': '.gif', 'video/mp4': '.mp4', 'application/pdf': '.pdf' }[file.mimetype];
      if (!ext) return cb(new Error('Unsupported file type'));
      cb(null, randomBytes(16).toString('hex') + ext);
    }
  }),
  limits: { fileSize: 15 * 1024 * 1024 }
});

async function menuPhoto(req, res) {
  if (!req.file || !['image/jpeg','image/png','image/webp','image/gif'].includes(req.file.mimetype)) {
    return res.status(400).json({ success: false, error: 'Choose a JPEG, PNG, WebP or GIF' });
  }
  const filename = 'menu_' + req.user.id + '_' + randomBytes(16).toString('hex') + '.jpg';
  const target = path.join(uploadsDir, filename);
  const source = path.join(require('os').tmpdir(), randomBytes(24).toString('hex'));
  try {
    await fs.promises.writeFile(source, req.file.buffer, { flag: 'wx', mode: 0o600 });
    await convert('python3', ['-c', [
      'import sys',
      'from PIL import Image, ImageOps',
      'im = Image.open(sys.argv[1], formats=["JPEG","PNG","WEBP","GIF"])',
      'if im.width * im.height > 25000000: raise ValueError()',
      'im.thumbnail((800,800))',
      'ImageOps.exif_transpose(im).convert("RGB").save(sys.argv[2],"JPEG",quality=85)'
    ].join('\n'), source, target], { timeout: 15000 });
    await logAudit(req, 'UPLOAD_MENU_PHOTO', filename);
    res.json({ success: true, data: [{ file_path: '/api/v1/public/uploads/' + filename }] });
  } catch {
    await fs.promises.unlink(target).catch(() => {});
    res.status(400).json({ success: false, error: 'Invalid or oversized photo' });
  } finally {
    await fs.promises.unlink(source).catch(() => {});
  }
}

// GET /api/v1/media
router.get('/', authenticate, requirePermission('manage_media'), async (req, res) => {
  try {
    const { search, type } = req.query;
    let sql = 'SELECT m.*, u.full_name as uploader_name FROM media_library m LEFT JOIN users u ON m.uploaded_by = u.id WHERE 1=1';
    const params = [];

    if (search) {
      sql += ' AND (m.original_name LIKE ? OR m.alt_text_ar LIKE ? OR m.alt_text_en LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (type === 'image') {
      sql += ' AND m.mime_type LIKE "image/%"';
    } else if (type === 'video') {
      sql += ' AND m.mime_type LIKE "video/%"';
    }

    sql += ' ORDER BY m.id DESC';
    const files = await query(sql, params);
    res.json({ success: true, data: files });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to fetch media files' });
  }
});

// POST /api/v1/media/upload
router.post('/upload', authenticate, (req, res, next) => {
  if (req.user.role === 'menu_editor') {
    return photo.single('files')(req, res, err => err ? next(err) : menuPhoto(req, res).catch(next));
  }
  const perms = (req.user && req.user.permissions) || [];
  if (perms.includes('*') || perms.includes('manage_media') || perms.includes('manage_menu')) {
    return next();
  }
  return res.status(403).json({ success: false, error: "Forbidden: Permission required" });
}, upload.array('files', 10), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, error: 'No files uploaded' });
    }

    const uploadedFiles = [];

    for (const file of req.files) {
      // Auto-compress uploaded images to sharp ~20-30KB thumbnails
      if (file.mimetype && file.mimetype.startsWith('image/')) {
        try {

          const pyScript = `from PIL import Image; import sys; im = Image.open(sys.argv[1]); im = im.convert('RGB'); im.thumbnail((500, 500), Image.Resampling.LANCZOS); im.save(sys.argv[1], 'JPEG', quality=82, optimize=True)`;
          await convert('python3', ['-c', pyScript, file.path], { timeout: 15000 });
        } catch (e) {
          console.error('Auto upload compression error:', e);
        }
      }

      let relativePath = `/api/v1/public/uploads/${file.filename}`;

      const result = await run(`
        INSERT INTO media_library (file_name, original_name, file_path, mime_type, file_size, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [file.filename, file.filename, relativePath, file.mimetype, file.size, req.user.id]);

      uploadedFiles.push({
        id: result.id,
        file_name: file.filename,
        original_name: file.filename,
        file_path: relativePath,
        mime_type: file.mimetype,
        file_size: file.size
      });
    }

    await logAudit(req, 'UPLOAD_MEDIA', `Uploaded ${uploadedFiles.length} file(s)`);
    res.json({ success: true, message: 'Files uploaded successfully', data: uploadedFiles });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ success: false, error: err.message || 'File upload failed' });
  }
});

// PUT /api/v1/media/:id (Update Alt text & caption)
router.put('/:id', authenticate, requirePermission('manage_media'), async (req, res) => {
  try {
    const { alt_text_en, alt_text_ar, caption_en, caption_ar } = req.body;
    await run(`
      UPDATE media_library SET
        alt_text_en = ?, alt_text_ar = ?, caption_en = ?, caption_ar = ?
      WHERE id = ?
    `, [alt_text_en || '', alt_text_ar || '', caption_en || '', caption_ar || '', req.params.id]);

    await logAudit(req, 'UPDATE_MEDIA_META', `Updated alt text for media ID ${req.params.id}`);
    res.json({ success: true, message: 'Media details updated' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to update media details' });
  }
});

// DELETE /api/v1/media/:id
router.delete('/:id', authenticate, requirePermission('manage_media'), async (req, res) => {
  try {
    const media = await get('SELECT * FROM media_library WHERE id = ?', [req.params.id]);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }

    // Unlink physical file if inside uploads directory
    const fullPath = path.join(__dirname, '..', media.file_path);
    if (fs.existsSync(fullPath)) {
      try { fs.unlinkSync(fullPath); } catch (e) {}
    }

    await run('DELETE FROM media_library WHERE id = ?', [media.id]);
    await logAudit(req, 'DELETE_MEDIA', `Deleted media file '${media.original_name}'`);

    res.json({ success: true, message: 'Media file deleted successfully' });
  } catch (err) {
    res.status(500).json({ success: false, error: 'Failed to delete media file' });
  }
});

module.exports = router;
