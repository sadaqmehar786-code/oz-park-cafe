const { run } = require('../db');
const { logAudit } = require('./auth');
const fs = require('node:fs');
const path = require('node:path');

const fields = new Set(['name_en', 'name_ar', 'description_en', 'description_ar', 'image_url', 'availability_status']);
const statuses = ['available', 'unavailable'];
const fail = (res, status, error) => res.status(status).json({ success: false, error });

function validPhoto(value, userId) {
  if (value === '') return true;
  const file = path.basename(value);
  return value === '/api/v1/public/uploads/' + file &&
    file.startsWith('menu_' + userId + '_') && /^menu_\d+_[a-f0-9]{32}\.jpg$/.test(file) &&
    fs.existsSync(path.join(__dirname, '..', 'uploads', file));
}

// Only columns from the fixed set above can enter the editor's UPDATE.
// Never run the general menu save, size replacement or media cleanup for this role.
function editContent(table) {
  return async (req, res, next) => {
    if (req.user.role !== 'menu_editor') return next();
    const body = req.body;
    if (!body || Array.isArray(body)) return fail(res, 400, 'Expected item fields');
    const keys = Object.keys(body);
    if (keys.some(k => !fields.has(k))) return fail(res, 403, 'Restricted field');
    for (const key of keys) {
      const value = body[key];
      if (typeof value !== 'string') return fail(res, 400, 'Expected text');
      if (key === 'image_url') {
        if (!validPhoto(value, req.user.id)) return fail(res, 400, 'Use a menu photo upload');
      } else if (key === 'availability_status') {
        if (!statuses.includes(value)) return fail(res, 400, 'Invalid availability');
      } else {
        if (/[<>\x00]/.test(value) || value.length > 4000) return fail(res, 400, 'Use plain text');
        if (key.startsWith('name_') && (!value.trim() || value.length > 200)) return fail(res, 400, 'Invalid name');
      }
    }
    if (!keys.length) return res.json({ success: true });
    const result = await run('UPDATE ' + table + ' SET ' + keys.map(k => k + ' = ?').join(', ') +
      ', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL',
      [...keys.map(k => body[k]), req.params.id]);
    if (!result.changes) return fail(res, 404, 'Item not found');
    await logAudit(req, table === 'menu_items' ? 'UPDATE_MENU_ITEM' : 'UPDATE_RESTAURANT_ITEM',
      { id: req.params.id, fields: keys, status: body.availability_status });
    res.json({ success: true });
  };
}

function setAvailability(table) {
  return async (req, res) => {
    const status = req.body?.status;
    if (!statuses.includes(status)) return fail(res, 400, 'Invalid availability');
    if (Object.keys(req.body).length !== 1) return fail(res, 403, 'Only status is allowed');
    const result = await run('UPDATE ' + table +
      ' SET availability_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL',
      [status, req.params.id]);
    if (!result.changes) return fail(res, 404, 'Item not found');
    await logAudit(req, table === 'menu_items' ? 'TOGGLE_MENU_AVAILABILITY' : 'TOGGLE_RESTAURANT_AVAILABILITY',
      { id: req.params.id, status });
    res.json({ success: true });
  };
}

module.exports = { editContent, setAvailability };
