const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { initDb } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize Database
const ready = initDb().then(() => require('./restaurant_db').initRestaurantDb());

// Middleware
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  if (/^\/(admin|api\/v1\/auth)/i.test(req.path)) res.set('Cache-Control', 'no-store');
  next();
});
app.use(cors());
app.use(cookieParser());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Serve uploads statically via public API path for Amplify proxying
app.use('/api/v1/public/uploads', express.static(path.join(__dirname, 'uploads'), { setHeaders: res => res.set('Content-Security-Policy', "default-src 'none'; sandbox") }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { setHeaders: res => res.set('Content-Security-Policy', "default-src 'none'; sandbox") }));

// Direct dynamic API asset endpoints to bypass static caches (Express 5 compatible)
app.get('/api/v1/public/admin-app-js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'assets', 'admin_app_v2.js'));
});

app.get('/admin-assets/app.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'assets', 'admin_app_v2.js'));
});

app.get('/admin/app.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'assets', 'admin_app_v2.js'));
});

app.get('/assets/admin_app_v2.js', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('application/javascript');
  res.sendFile(path.join(__dirname, 'assets', 'admin_app_v2.js'));
});

app.get('/admin-assets/style.css', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('text/css');
  res.sendFile(path.join(__dirname, 'admin', 'style.css'));
});

app.get('/admin/style.css', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.type('text/css');
  res.sendFile(path.join(__dirname, 'admin', 'style.css'));
});

app.use('/admin-assets', express.static(path.join(__dirname, 'admin')));

// API Routes
app.use('/api/v1/auth', require('./routes/auth'));
app.use('/api/v1/dashboard', require('./routes/dashboard'));
app.use('/api/v1/pages', require('./routes/pages'));
app.use('/api/v1/menu', require('./routes/menu'));
app.use('/api/v1/restaurant', require('./routes/restaurant'));
app.use('/api/v1/offers', require('./routes/offers'));
app.use('/api/v1/blog', require('./routes/blog'));
app.use('/api/v1/seo', require('./routes/seo'));
app.use('/api/v1/media', require('./routes/media'));
app.use('/api/v1/gallery', require('./routes/gallery'));
app.use('/api/v1/users', require('./routes/users'));
app.use('/api/v1/roles', require('./routes/roles'));
app.use('/api/v1/settings', require('./routes/settings'));
app.use('/api/v1/activity', require('./routes/activity'));
app.use('/api/v1/public', require('./routes/public'));

// SEO Dynamic Endpoint Routes
app.get('/sitemap.xml', require('./routes/seo'));
app.get('/robots.txt', require('./routes/seo'));

// Serve Admin SPA Dashboard
app.use('/admin', express.static(path.join(__dirname, 'admin')));
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});

// Express 5 regex route for admin subroutes
app.get(/^\/admin\/.*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});

// Clean URL Redirects: /menu.html -> /menu
app.get('/menu.html', (req, res) => {
  res.redirect(301, '/menu');
});

app.get('/menu', (req, res) => {
  res.sendFile(path.join(__dirname, 'menu.html'));
});

// Clean URL Redirects: /restaurant-menu.html -> /restaurant-menu
app.get('/restaurant-menu.html', (req, res) => {
  res.redirect(301, '/restaurant-menu');
});

app.get('/restaurant-menu', (req, res) => {
  res.sendFile(path.join(__dirname, 'restaurant-menu.html'));
});

// Clean URL Redirects: /order and /hotel -> order.html
app.get('/order.html', (req, res) => {
  res.redirect(301, '/order');
});

app.get('/hotel.html', (req, res) => {
  res.redirect(301, '/hotel');
});

app.get(['/order', '/hotel'], (req, res) => {
  res.sendFile(path.join(__dirname, 'order.html'));
});

// Serve Public Website Static Assets
app.use('/assets', express.static(path.join(__dirname, 'assets')));
for (const file of ['index.html', 'menu.html', 'restaurant-menu.html', 'order.html', 'style.css', 'script.js']) {
  app.get('/' + file, (req, res) => res.sendFile(path.join(__dirname, file)));
}
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.use((req, res) => res.status(404).json({ success: false, error: 'Not found' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  res.status(err.status || 400).json({ success: false, error: 'Invalid request' });
});

ready.then(() => app.listen(PORT, process.env.HOST || '127.0.0.1', () => {
  console.log('OZ Park listening on port', PORT);
})).catch(err => {
  console.error('Database initialization failed', err.message);
  process.exit(1);
});

module.exports = app;
