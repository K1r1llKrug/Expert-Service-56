const express = require('express');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const path = require('path');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const fs = require('fs');
const mysql = require('mysql2');
require('dotenv').config();

const app = express();
const PORT = 3000;

// ============================================
// ПОДКЛЮЧЕНИЕ К MYSQL
// ============================================
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'expert_service',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

const promisePool = pool.promise();

// Хранилище сессий в MySQL
const sessionStore = new MySQLStore({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'expert_service'
});

// Функции для работы с БД
async function query(sql, params = []) {
    const [rows] = await promisePool.execute(sql, params);
    return rows;
}

async function get(sql, params = []) {
    const rows = await query(sql, params);
    return rows[0] || null;
}

async function run(sql, params = []) {
    const [result] = await promisePool.execute(sql, params);
    return { lastID: result.insertId };
}

async function all(sql, params = []) {
    return await query(sql, params);
}

// ============================================
// НАСТРОЙКА ЗАГРУЗКИ ФАЙЛОВ
// ============================================
const uploadDir = path.join(__dirname, 'public/uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'public/uploads/');
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname).toLowerCase();
        cb(null, 'avatar-' + uniqueSuffix + ext);
    }
});

const upload = multer({
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const allowedTypes = /jpeg|jpg|png|gif|webp/;
        const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
        const mimetype = allowedTypes.test(file.mimetype);
        if (mimetype && extname) {
            return cb(null, true);
        }
        cb(new Error('Только изображения'));
    }
});

// ============================================
// MIDDLEWARE
// ============================================
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Сессии
app.use(session({
    secret: 'expert-service-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    store: sessionStore,
    cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 }
}));

// Middleware для проверки авторизации
function isAuthenticated(req, res, next) {
    if (req.session.userId) return next();
    res.status(401).json({ error: 'Не авторизован' });
}

function isAdmin(req, res, next) {
    if (req.session.userId && req.session.role === 'admin') return next();
    res.status(403).json({ error: 'Доступ запрещён' });
}

function isMaster(req, res, next) {
    if (req.session.userId && (req.session.role === 'master' || req.session.role === 'admin')) return next();
    res.status(403).json({ error: 'Доступ запрещён' });
}

// ============================================
// AI ЧАТ (Ollama - полный AI)
// ============================================

const fetch = (...args) => import('node-fetch').then(({default: fetch}) => fetch(...args));

// Функция для запроса к Ollama
app.post('/api/chat', async (req, res) => {
    const { message } = req.body;
    
   const systemPrompt = `Ты - эксперт по ремонту бытовой техники сервисного центра "Эксперт Сервис" в Оренбурге.

Отвечай на русском языке кратко и полезно.

Знания:
- Вся бытовая техника в России работает от 220 вольт
- Если техника не включается → проверь розетку
- При поломке → предложи диагностику

Контакты: +7 (3532) 61-11-38

Вопрос: ${message}

Ответ:`;

    try {
        const response = await fetch('http://localhost:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'llama3.2',  // ← ИЗМЕНИЛИ ЗДЕСЬ
                prompt: systemPrompt,
                stream: false,
                options: { temperature: 0.7, num_predict: 300 }
            })
        });
        
        const data = await response.json();
        res.json({ response: data.response });
    } catch (error) {
        res.json({ response: 'Позвоните: +7 (3532) 61-11-38' });
    }
});

// API для чата
app.post('/api/chat', async (req, res) => {
    const { message } = req.body;
    
    if (!message) {
        return res.status(400).json({ error: 'Сообщение не может быть пустым' });
    }
    
    console.log('📨 Вопрос:', message);
    
    // Пробуем получить ответ от Ollama
    let aiResponse = await askOllama(message);
    
    // Если Ollama не отвечает, используем заглушку с объяснением
    if (!aiResponse) {
        aiResponse = `🤖 *AI-помощник временно в автономном режиме* 😔

Пожалуйста, напишите мне в чат поддержки или позвоните:
📞 +7 (3532) 61-11-38

Ваш вопрос: "${message.substring(0, 100)}..."

Я отвечу вам в ближайшее время! ✨`;
    }
    
    console.log('📨 Ответ от AI получен');
    res.json({ response: aiResponse });
});

// Проверка статуса Ollama
app.get('/api/ollama/status', async (req, res) => {
    try {
        const response = await fetch('http://localhost:11434/api/tags');
        const data = await response.json();
        res.json({ status: 'ok', models: data.models || [] });
    } catch (error) {
        res.json({ status: 'error', message: error.message });
    }
});

// ============================================
// AUTH ROUTES
// ============================================
app.post('/api/register', async (req, res) => {
    const { name, email, password, role = 'user' } = req.body;
    if (!name || !email || !password) {
        return res.status(400).json({ error: 'Все поля обязательны' });
    }
    
    try {
        const existing = await get('SELECT id FROM users WHERE email = ?', [email]);
        if (existing) {
            return res.status(400).json({ error: 'Email уже существует' });
        }
        
        const hashedPassword = await bcrypt.hash(password, 10);
        const result = await run(
            'INSERT INTO users (name, email, password, role, avatar) VALUES (?, ?, ?, ?, ?)',
            [name, email, hashedPassword, role, null]
        );
        res.json({ id: result.lastID, message: 'Регистрация успешна' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    
    try {
        const user = await get('SELECT * FROM users WHERE email = ?', [email]);
        
        if (!user) {
            return res.status(401).json({ error: 'Неверный email или пароль' });
        }
        
        const valid = await bcrypt.compare(password, user.password);
        
        if (!valid) {
            return res.status(401).json({ error: 'Неверный email или пароль' });
        }
        
        req.session.userId = user.id;
        req.session.role = user.role;
        req.session.userName = user.name;
        
        res.json({
            role: user.role,
            name: user.name,
            avatar: user.avatar || '/uploads/default-avatar.png'
        });
    } catch (err) {
        res.status(500).json({ error: 'Ошибка сервера' });
    }
});

app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ message: 'Выход выполнен' });
});

app.get('/api/me', async (req, res) => {
    if (!req.session.userId) {
        return res.status(401).json({ error: 'Не авторизован' });
    }
    
    try {
        const user = await get('SELECT id, name, email, role, avatar FROM users WHERE id = ?', [req.session.userId]);
        if (!user) {
            return res.status(404).json({ error: 'Пользователь не найден' });
        }
        res.json({
            ...user,
            avatar: user.avatar || '/uploads/default-avatar.png'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// PROFILE UPDATE
// ============================================
app.put('/api/profile', isAuthenticated, upload.single('avatar'), async (req, res) => {
    const { name, currentPassword, newPassword } = req.body;
    const userId = req.session.userId;
    
    try {
        const user = await get('SELECT * FROM users WHERE id = ?', [userId]);
        
        let updateFields = [];
        let updateValues = [];
        
        if (name && name !== user.name) {
            updateFields.push('name = ?');
            updateValues.push(name);
            req.session.userName = name;
        }
        
        if (currentPassword && newPassword) {
            const valid = await bcrypt.compare(currentPassword, user.password);
            if (!valid) {
                return res.status(400).json({ error: 'Текущий пароль неверен' });
            }
            const hashedPassword = await bcrypt.hash(newPassword, 10);
            updateFields.push('password = ?');
            updateValues.push(hashedPassword);
        }
        
        if (req.file) {
            updateFields.push('avatar = ?');
            updateValues.push('/uploads/' + req.file.filename);
        }
        
        if (updateFields.length > 0) {
            updateValues.push(userId);
            await run(`UPDATE users SET ${updateFields.join(', ')} WHERE id = ?`, updateValues);
        }
        
        const updatedUser = await get('SELECT id, name, email, role, avatar FROM users WHERE id = ?', [userId]);
        
        res.json({
            ...updatedUser,
            avatar: updatedUser.avatar || '/uploads/default-avatar.png'
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// REQUESTS
// ============================================
app.post('/api/requests', isAuthenticated, async (req, res) => {
    const { name, phone, service, description, address, date } = req.body;
    const userId = req.session.userId;
    
    if (!name || !phone || !service) {
        return res.status(400).json({ error: 'Заполните обязательные поля' });
    }
    
    try {
        const result = await run(
            `INSERT INTO requests (user_id, name, phone, service, description, address, preferred_date, status) 
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [userId, name, phone, service, description || '', address || '', date || '', 'new']
        );
        res.json({ id: result.lastID, message: 'Заявка успешно отправлена!' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/requests', isAuthenticated, async (req, res) => {
    const userId = req.session.userId;
    const role = req.session.role;
    
    let query = `
        SELECT r.*, u.name as user_name 
        FROM requests r
        LEFT JOIN users u ON r.user_id = u.id
    `;
    let params = [];
    
    if (role === 'user') {
        query += ' WHERE r.user_id = ?';
        params.push(userId);
    }
    
    query += ' ORDER BY r.created_at DESC';
    
    try {
        const rows = await all(query, params);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/requests/:id/status', isMaster, async (req, res) => {
    const { status } = req.body;
    const requestId = req.params.id;
    
    const validStatuses = ['new', 'in_progress', 'completed', 'cancelled'];
    if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: 'Неверный статус' });
    }
    
    try {
        await run('UPDATE requests SET status = ? WHERE id = ?', [status, requestId]);
        res.json({ message: 'Статус обновлён' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// REVIEWS
// ============================================
app.get('/api/reviews', async (req, res) => {
    try {
        const rows = await all('SELECT * FROM reviews ORDER BY created_at DESC');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/reviews', isAuthenticated, async (req, res) => {
    const { rating, comment } = req.body;
    const userId = req.session.userId;
    const userName = req.session.userName;
    
    if (!comment) {
        return res.status(400).json({ error: 'Напишите отзыв' });
    }
    
    try {
        const result = await run(
            'INSERT INTO reviews (user_id, user_name, rating, comment) VALUES (?, ?, ?, ?)',
            [userId, userName, rating || 5, comment]
        );
        res.json({ id: result.lastID, message: 'Спасибо за отзыв!' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/reviews/:id/response', isMaster, async (req, res) => {
    const { response } = req.body;
    const reviewId = req.params.id;
    
    try {
        await run('UPDATE reviews SET master_response = ? WHERE id = ?', [response, reviewId]);
        res.json({ message: 'Ответ добавлен' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// SERVICES
// ============================================
app.get('/api/services', async (req, res) => {
    try {
        const rows = await all('SELECT * FROM services ORDER BY id');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// NEWS
// ============================================
app.get('/api/news', async (req, res) => {
    try {
        const rows = await all('SELECT * FROM news ORDER BY created_at DESC');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// VACANCIES
// ============================================
app.get('/api/vacancies', async (req, res) => {
    try {
        const rows = await all('SELECT * FROM vacancies ORDER BY created_at DESC');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// PHOTOS
// ============================================
app.get('/api/photos', async (req, res) => {
    try {
        const rows = await all('SELECT * FROM photos ORDER BY created_at DESC');
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN USERS
// ============================================
app.get('/api/admin/users', isAdmin, async (req, res) => {
    try {
        const rows = await all('SELECT id, name, email, role, avatar, created_at FROM users');
        const usersWithAvatar = rows.map(user => ({
            ...user,
            avatar: user.avatar || '/uploads/default-avatar.png'
        }));
        res.json(usersWithAvatar);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/users/:id/role', isAdmin, async (req, res) => {
    const { role } = req.body;
    const userId = req.params.id;
    
    if (!['admin', 'master', 'user'].includes(role)) {
        return res.status(400).json({ error: 'Неверная роль' });
    }
    
    try {
        await run('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
        res.json({ message: 'Роль обновлена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/users/:id', isAdmin, async (req, res) => {
    const userId = req.params.id;
    
    if (userId == req.session.userId) {
        return res.status(400).json({ error: 'Нельзя удалить самого себя' });
    }
    
    try {
        await run('DELETE FROM users WHERE id = ?', [userId]);
        res.json({ message: 'Пользователь удалён' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN SERVICES
// ============================================
app.post('/api/admin/services', isAdmin, upload.single('image'), async (req, res) => {
    const { name, description, price } = req.body;
    const image = req.file ? '/uploads/' + req.file.filename : null;
    
    if (!name) return res.status(400).json({ error: 'Название обязательно' });
    
    try {
        const result = await run(
            'INSERT INTO services (name, description, price, image) VALUES (?, ?, ?, ?)',
            [name, description || '', price || 0, image]
        );
        res.json({ id: result.lastID, message: 'Услуга добавлена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/services/:id', isAdmin, upload.single('image'), async (req, res) => {
    const { name, description, price } = req.body;
    const id = req.params.id;
    const image = req.file ? '/uploads/' + req.file.filename : null;
    
    let query = 'UPDATE services SET name = ?, description = ?, price = ?';
    let params = [name, description || '', price || 0];
    
    if (image) {
        query += ', image = ?';
        params.push(image);
    }
    
    query += ' WHERE id = ?';
    params.push(id);
    
    try {
        await run(query, params);
        res.json({ message: 'Услуга обновлена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/services/:id', isAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        await run('DELETE FROM services WHERE id = ?', [id]);
        res.json({ message: 'Услуга удалена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN NEWS
// ============================================
app.post('/api/admin/news', isAdmin, async (req, res) => {
    const { title, content } = req.body;
    
    if (!title || !content) {
        return res.status(400).json({ error: 'Заголовок и содержание обязательны' });
    }
    
    try {
        const result = await run('INSERT INTO news (title, content) VALUES (?, ?)', [title, content]);
        res.json({ id: result.lastID, message: 'Новость добавлена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/news/:id', isAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        await run('DELETE FROM news WHERE id = ?', [id]);
        res.json({ message: 'Новость удалена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN VACANCIES
// ============================================
app.post('/api/admin/vacancies', isAdmin, async (req, res) => {
    const { title, description, requirements, salary } = req.body;
    
    if (!title || !description) {
        return res.status(400).json({ error: 'Название и описание обязательны' });
    }
    
    try {
        const result = await run(
            'INSERT INTO vacancies (title, description, requirements, salary) VALUES (?, ?, ?, ?)',
            [title, description, requirements || '', salary || 'договорная']
        );
        res.json({ id: result.lastID, message: 'Вакансия добавлена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/vacancies/:id', isAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        await run('DELETE FROM vacancies WHERE id = ?', [id]);
        res.json({ message: 'Вакансия удалена' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN PHOTOS
// ============================================
app.post('/api/admin/photos', isAdmin, upload.single('image'), async (req, res) => {
    const { title } = req.body;
    const image = req.file ? '/uploads/' + req.file.filename : null;
    
    if (!image) {
        return res.status(400).json({ error: 'Изображение обязательно' });
    }
    
    try {
        const result = await run('INSERT INTO photos (title, image) VALUES (?, ?)', [title || '', image]);
        res.json({ id: result.lastID, message: 'Фото добавлено' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/admin/photos/:id', isAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        await run('DELETE FROM photos WHERE id = ?', [id]);
        res.json({ message: 'Фото удалено' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/admin/photos/:id', isAdmin, async (req, res) => {
    const { title } = req.body;
    const id = req.params.id;
    try {
        await run('UPDATE photos SET title = ? WHERE id = ?', [title, id]);
        res.json({ message: 'Название обновлено' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================
// ADMIN DASHBOARD
// ============================================
app.get('/admin/dashboard', (req, res) => {
    if (!req.session.userId || req.session.role !== 'admin') {
        return res.redirect('/login.html');
    }
    res.sendFile(path.join(__dirname, 'public/admin-dashboard.html'));
});

app.get('/master/dashboard', (req, res) => {
    if (!req.session.userId || (req.session.role !== 'master' && req.session.role !== 'admin')) {
        return res.redirect('/login.html');
    }
    res.sendFile(path.join(__dirname, 'public/master-dashboard.html'));
});

// ============================================
// ЗАПУСК СЕРВЕРА
// ============================================
app.listen(PORT, () => {
    console.log(`\n🚀 Сервер запущен на http://localhost:${PORT}`);
    console.log('\n📝 Учётные данные:');
    console.log('   👑 Администратор: admin@example.com / admin123');
    console.log('   🔧 Мастер: master@example.com / master123');
    console.log('   👤 Пользователь: user@example.com / user123');
    console.log('\n🤖 AI-чат доступен на всех страницах\n');
});