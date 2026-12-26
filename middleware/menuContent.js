const { get, run } = require('../db');
const { logAudit } = require('./auth');
const fs = require('node:fs');
const path = require('node:path');

const fields = new Set(['name_en', 'name_ar', 'description_en', 'description_ar',
  'image_url', 'availability_status', 'price', 'calories', 'category_id']);
const statuses = ['available', 'unavailable'];
const fail = (res, status, error) => res.status(status).json({ success: false, error });

function validPhoto(value, userId) {
  if (value === '') return true;
  const file = path.basename(value);
  return value === '/api/v1/public/uploads/' + file &&
    file.startsWith('menu_' + userId + '_') && /^menu_\d+_[a-f0-9]{32}\.jpg$/.test(file) &&
    fs.existsSync(path.join(__dirname, '..', 'uploads', file));
}

const categoryFields = new Set(['name_en', 'name_ar', 'icon', 'display_order']);

function validateNewCategory(req, res, next) {
  if (req.user.role !== 'menu_editor') return next();
  const body = req.body;
  if (!body || Array.isArray(body)) return fail(res, 400, 'Expected category fields');
  if (Object.keys(body).some(k => !categoryFields.has(k))) return fail(res, 403, 'Restricted field');
  for (const name of [body.name_en, body.name_ar]) {
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[<>"\x00]/.test(name)) {
      return fail(res, 400, 'Enter plain category names in both languages');
    }
  }
  if (body.icon !== undefined && (typeof body.icon !== 'string' || body.icon.length > 32 ||
      !/^[\p{Extended_Pictographic}\p{Emoji_Component}\s]*$/u.test(body.icon))) {
    return fail(res, 400, 'Use an emoji for the category icon');
  }
  if (body.display_order !== undefined && !Number.isSafeInteger(body.display_order)) {
    return fail(res, 400, 'Invalid display order');
  }
  next();
}

// Only columns from the fixed set above can enter the editor's UPDATE.
// Never run the general menu save, size replacement or media cleanup for this role.
function editContent(table) {
  return async (req, res, next) => {
    if (req.user.role !== 'menu_editor') return next();
    const body = req.body;
    if (!body || Array.isArray(body)) return fail(res, 400, 'Expected item fields');
    const creating = req.method === 'POST';
    const keys = Object.keys(body);
    if (keys.some(k => !fields.has(k))) return fail(res, 403, 'Restricted field');
    for (const key of keys) {
      const value = body[key];
      if (key === 'price') {
        if (!Number.isFinite(value) || value < 0 || Number(value.toFixed(2)) !== value) {
          return fail(res, 400, 'Enter a non-negative price in SAR with up to two decimals');
        }
        continue;
      }
      if (key === 'calories') {
        if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
          return fail(res, 400, 'Calories must be blank or a non-negative whole number');
        }
        continue;
      }
      if (key === 'category_id') {
        const categories = table === 'menu_items' ? 'menu_categories' : 'restaurant_categories';
        if (!Number.isSafeInteger(value) || !await get('SELECT id FROM ' + categories + ' WHERE id = ?', [value])) {
          return fail(res, 400, 'Choose an existing category from this menu');
        }
        continue;
      }
      if (typeof value !== 'string') return fail(res, 400, 'Expected text');
      if (key === 'image_url') {
        if (!creating && !value) return fail(res, 403, 'Photo removal is restricted');
        if (!validPhoto(value, req.user.id)) return fail(res, 400, 'Use a menu photo upload');
      } else if (key === 'availability_status') {
        if (!statuses.includes(value)) return fail(res, 400, 'Invalid availability');
      } else {
        if (/[<>\x00]/.test(value) || value.length > 4000) return fail(res, 400, 'Use plain text');
        if (key.startsWith('name_') && (!value.trim() || value.length > 200)) return fail(res, 400, 'Invalid name');
      }
    }
    // Creation can use the normal insert only after checking every incoming field.
    if (creating) return next();
    if (!keys.length) return res.json({ success: true });
    const result = await run('UPDATE ' + table + ' SET ' + keys.map(k => k + ' = ?').join(', ') +
      ', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL',
      [...keys.map(k => body[k]), req.params.id]);
    if (!result.changes) return fail(res, 404, 'Item not found');
    await logAudit(req, table === 'menu_items' ? 'UPDATE_MENU_ITEM' : 'UPDATE_RESTAURANT_ITEM',
      { id: req.params.id, fields: keys, status: body.availability_status,
        price: body.price, calories: body.calories, category_id: body.category_id });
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

module.exports = { editContent, setAvailability, validateNewCategory };
