// Exercise both route modules against an isolated, disposable SQLite database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const express = require('express');

test('F&B access on both menus', async t => {
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'oz-access-'));
  for (const dir of ['middleware', 'routes']) fs.cpSync(path.join(__dirname, '..', dir), path.join(tmp, dir), { recursive: true });
  for (const file of ['db.js', 'restaurant_db.js']) fs.copyFileSync(path.join(__dirname, '..', file), path.join(tmp, file));
  fs.symlinkSync(path.resolve(__dirname, '../node_modules'), path.join(tmp, 'node_modules'), 'junction');
  const load = file => require(path.join(tmp, file));
  const { db, initDb, get, run } = load('db.js');
  t.after(async () => {
    await new Promise(resolve => db.close(resolve));
    fs.unlinkSync(path.join(tmp, 'node_modules'));
    fs.rmSync(tmp, { recursive: true });
  });
  const password = randomBytes(24).toString('hex');
  process.env.OZ_INITIAL_ADMIN_PASSWORD = password;
  await initDb();
  await load('restaurant_db.js').initRestaurantDb();
  const editor = await get("SELECT id FROM roles WHERE slug='menu_editor'");
  await run("UPDATE users SET role_id=?", [editor.id]);
  const app = express();
  app.use(express.json());
  for (const section of ['auth', 'menu', 'restaurant', 'settings', 'users', 'media']) {
    app.use('/api/v1/' + section, load('routes/' + section + '.js'));
  }
  const server = app.listen(0,'127.0.0.1');
  await require('node:events').once(server,'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/v1/';
  let cookie = '';
  async function request(route, method, body, status) {
    const res = await fetch(base + route, { method, body: JSON.stringify(body), headers: { cookie, 'Content-Type': 'application/json' } });
    assert.equal(res.status, status, method + ' ' + route + ' returned ' + res.status);
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res.json();
  }
  await request('auth/login','POST',{email:'admin@ozparkcafe.com', password},200);
  await request('users', 'GET', undefined, 403);
  await request('settings/general', 'PUT', {}, 403);
  await request('media/1', 'DELETE', {}, 403);
  await request('menu/items/1/image', 'DELETE', {}, 403);
  for (const section of ['menu','restaurant']) {
    const table = section + '_items';
    const row = await get('SELECT * FROM ' + table + ' LIMIT 1');
    const url = section + '/items/' + row.id;
    const read = () => get('SELECT * FROM ' + table + ' WHERE id=?', [row.id]);
    for (const field of ['discount_price','display_order','sizes','is_featured','seo_title','ingredients_ar','allergens','deleted_at']) {
      await request(url,'PUT',{name_en:'blocked',[field]:1},403);
    }
    await request(url,'DELETE',{},403);
    const category = {name_en:'Seasonal', name_ar:'موسمي', icon:section === 'menu' ? '☕' : '🍽️', display_order:7};
    await request(section+'/categories','POST',{...category,status:'inactive'},403);
    await request(section+'/categories','POST',{...category,icon:'<script>'},400);
    const created = await request(section+'/categories','POST',category,200);
    await request(section+'/categories','POST',category,400);
    const item = {category_id:created.id, name_en:'New item', name_ar:'صنف جديد', price:12.75, calories:0, image_url:''};
    await request(section+'/items','POST',{...item,deleted_at:'today'},403);
    await request(section+'/items','POST',{...item,price:-1},400);
    const added = await request(section+'/items','POST',item,200);
    await request(section+'/items/'+added.id,'DELETE',{},403);
    await request(section+'/categories/'+created.id,'DELETE',{},403);
    const saved = await get('SELECT * FROM '+table+' WHERE id=?',[added.id]);
    assert.equal(saved.category_id,created.id);
    assert.equal(saved.calories,0);
    assert.equal(saved.price,item.price);
    assert.equal(saved.deleted_at,null);
    await request(section+'/categories/'+row.category_id,'PUT',{},403);
    await request(section+'/categories/'+row.category_id,'DELETE',{},403);
    for (const invalid of [{calories:-1},{calories:1.5},{price:-1},{price:1.234},{category_id:-1}]) {
      await request(url,'PUT',{name_en:'blocked',...invalid},400);
    }
    await request(section+'/items','POST',{},400);
    await request(url,'PUT',{image_url:''},403);
    await request(url+'/availability','PATCH',{status:'invalid'},400);
    await request(url+'/availability','PATCH',{status:'available',calories:0},403);
    assert.deepEqual(await read(),row);
    const update = {name_en:'Example',name_ar:'مثال',description_en:'Content',description_ar:'وصف'};
    const other = await get('SELECT id FROM ' + section + '_categories WHERE id != ? LIMIT 1',[row.category_id]);
    Object.assign(update,{price:18.75,calories:0,category_id:other.id});
    await request(url,'PUT',update,200);
    await request(url+'/availability','PATCH',{status:'unavailable'},200);
    const after = await read();
    assert.deepEqual(after,{...row,...update,updated_at:after.updated_at,availability_status:'unavailable'});
    await request(url,'PUT',{calories:null},200);
    assert.equal((await read()).calories,null);
  }
  assert.ok(await get("SELECT id FROM audit_logs WHERE action='TOGGLE_RESTAURANT_AVAILABILITY'"));
});
