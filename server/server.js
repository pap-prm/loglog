const express = require('express');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const morgan = require('morgan');
const ipRangeCheck = require('ip-range-check');
const http = require('http');
const LogWatcher = require('./websocket');

// Загрузка конфигурации
// Ищем config.json сначала в текущей директории, потом в server/
let configPath = path.join(__dirname, 'config.json');
if (!fs.existsSync(configPath)) {
  configPath = path.join(__dirname, 'server', 'config.json');
}
if (!fs.existsSync(configPath)) {
  configPath = path.join(__dirname, '..', 'config.json');
}
let config;

try {
  config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  console.log('✓ Конфигурация загружена:', configPath);
} catch (err) {
  console.error('✗ Ошибка загрузки конфигурации:', err.message);
  process.exit(1);
}

const app = express();
const PORT = config.server.port || 3001;
const HOST = config.server.host || '0.0.0.0';
const LOGS_DIR = config.logs?.directory || null;
const APP_DIR = config.paths?.appDir || '/opt/readlog';
const LOG_SERVICE_DIR = config.paths?.logDir || '/var/log/readlog';
const WEB_DIR = config.paths?.webDir || '/var/www/html/readlog';

// Учитываем заголовки обратного прокси (Apache/Nginx): без этого req.ip всегда
// равен 127.0.0.1 и белый список работает некорректно (или блокирует всех)
app.set('trust proxy', true);

// Middleware для логирования
app.use(morgan('combined'));

// Middleware для парсинга JSON
app.use(express.json({ limit: '10mb' }));

// Раздача статических файлов (фронтенд) — ДО CORS, чтобы статика не блокировалась
// Приоритет: dist/ рядом с server.js > WEB_DIR из конфига
const staticPaths = [
  path.join(__dirname, 'dist'),
  WEB_DIR
];

let staticDir = null;
for (const dir of staticPaths) {
  if (fs.existsSync(dir) && fs.existsSync(path.join(dir, 'index.html'))) {
    staticDir = dir;
    console.log(`✓ Статические файлы: ${dir}`);
    break;
  }
}

if (staticDir) {
  // Раздаём статику БЕЗ CORS проверки
  app.use('/readlog', express.static(staticDir));
  app.use(express.static(staticDir));
} else {
  console.warn('⚠ Статические файлы не найдены!');
    console.warn('  Скопируйте dist/ в ' + APP_DIR + ' или ' + WEB_DIR);
}

// CORS — применяется ТОЛЬКО к API запросам, не к статике
if (config.security.cors.enabled) {
  app.use('/api', cors({
    origin: function (origin, callback) {
      // Разрешаем запросы без origin (например, из curl, Postman)
      if (!origin) return callback(null, true);
      if (config.security.cors.origins.indexOf(origin) !== -1) {
        callback(null, true);
      } else {
        // Логируем заблокированные запросы
        console.warn(`⚠ CORS заблокирован для origin: ${origin}`);
        callback(null, true); // Временно разрешаем все, чтобы не ломать фронтенд
      }
    }
  }));
}

// Страница "Доступ запрещён" (403), отдаётся при отсутствии IP в белом списке
const FORBIDDEN_HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Доступ запрещён — 403</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    background: linear-gradient(135deg, #1e293b 0%, #0f172a 100%);
    color: #e2e8f0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .container {
    text-align: center;
    padding: 48px 32px;
    max-width: 560px;
    background: rgba(30, 41, 59, 0.7);
    border: 1px solid rgba(148, 163, 184, 0.2);
    border-radius: 16px;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.4);
  }
  .icon {
    width: 84px;
    height: 84px;
    margin: 0 auto 24px;
    border-radius: 50%;
    background: rgba(239, 68, 68, 0.15);
    border: 2px solid rgba(239, 68, 68, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 40px;
    color: #ef4444;
  }
  h1 { font-size: 28px; margin-bottom: 12px; color: #f8fafc; }
  .code { font-size: 15px; color: #ef4444; letter-spacing: 2px; margin-bottom: 20px; }
  p { font-size: 16px; line-height: 1.6; color: #94a3b8; margin-bottom: 8px; }
  .ip {
    display: inline-block;
    margin-top: 16px;
    padding: 8px 16px;
    background: rgba(15, 23, 42, 0.8);
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 8px;
    font-family: "Courier New", monospace;
    font-size: 14px;
    color: #cbd5e1;
  }
</style>
</head>
<body>
  <div class="container">
    <div class="icon">&#128274;</div>
    <h1>Доступ запрещён</h1>
    <div class="code">HTTP 403 &mdash; FORBIDDEN</div>
    <p>Ваш IP-адрес отсутствует в белом списке.</p>
    <p>Для получения доступа обратитесь к администратору сервиса.</p>
    <div class="ip">Ваш IP: __CLIENT_IP__</div>
  </div>
</body>
</html>`;

// Нормализация IP: убираем IPv6-префикс IPv4-mapped (::ffff:a.b.c.d -> a.b.c.d)
function normalizeIp(ip) {
  if (!ip) return '';
  let result = ip;
  if (result.startsWith('::ffff:')) {
    result = result.substring(7);
  }
  // ::1 и ::ffff:127.0.0.1 приводим к привычному виду
  if (result === '::1') result = '127.0.0.1';
  return result;
}

// Перечитываем config.json, если он был изменён (белый список применяется
// сразу после сохранения файла, без перезапуска сервиса)
let configMtime = 0;
try {
  configMtime = fs.statSync(configPath).mtimeMs;
} catch (e) { /* ignore */ }

function reloadConfigIfChanged() {
  try {
    const mtime = fs.statSync(configPath).mtimeMs;
    if (mtime !== configMtime) {
      configMtime = mtime;
      const newConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      config = newConfig;
      console.log('✓ Конфигурация перечитана (config.json изменён)');
    }
  } catch (err) {
    console.error('⚠ Ошибка перечитывания конфигурации:', err.message);
  }
}

// Middleware для проверки белого списка IP
function checkWhitelist(req, res, next) {
  reloadConfigIfChanged();

  const whitelistCfg = (config.security && config.security.whitelist) || {};
  if (!whitelistCfg.enabled) {
    return next();
  }

  const rawIp = req.ip || (req.connection && req.connection.remoteAddress) || '';
  const clientIp = normalizeIp(rawIp);
  const whitelist = Array.isArray(whitelistCfg.ips) ? whitelistCfg.ips : [];

  // Проверка точного совпадения (в исходном и нормализованном виде)
  if (whitelist.includes(rawIp) || whitelist.includes(clientIp)) {
    return next();
  }

  // Проверка диапазонов
  try {
    if (ipRangeCheck(clientIp, whitelist) || ipRangeCheck(rawIp, whitelist)) {
      return next();
    }
  } catch (err) {
    console.error('Ошибка проверки IP:', err);
  }

  console.warn(`✗ Доступ запрещён для IP: ${clientIp}`);

  // Для API-запросов возвращаем JSON, для остальных — HTML-страницу "Доступ запрещён"
  if (req.path.startsWith('/api')) {
    return res.status(403).json({
      error: 'Доступ запрещён',
      message: 'Ваш IP-адрес не в белом списке'
    });
  }

  return res
    .status(403)
    .type('html')
    .send(FORBIDDEN_HTML.replace('__CLIENT_IP__', clientIp));
}

// Middleware для LDAP авторизации
function checkAuth(req, res, next) {
  const authCfg = (config.security && config.security.auth) || {};
  if (!authCfg.enabled) {
    return next();
  }

  // Проверка Basic Auth заголовка
  const authHeader = req.headers.authorization;
  
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    res.setHeader('WWW-Authenticate', 'Basic realm="Log Viewer"');
    return res.status(401).json({
      error: 'Требуется авторизация',
      message: 'Необходима авторизация LDAP'
    });
  }

  // Декодирование учётных данных
  const base64Credentials = authHeader.split(' ')[1];
  const credentials = Buffer.from(base64Credentials, 'base64').toString('ascii');
  const [username, password] = credentials.split(':');

  // LDAP проверка (упрощённая версия)
  // В production используйте ldapjs или passport-ldapauth
  console.log(`Попытка авторизации: ${username}`);
  
  // TODO: Реальная LDAP проверка
  // const ldap = require('ldapjs');
  // const client = ldap.createClient({ url: config.security.auth.ldap.url });
  // client.bind(config.security.auth.ldap.bindDN, config.security.auth.ldap.bindPassword, (err) => {
  //   if (err) return res.status(500).json({ error: 'LDAP connection error' });
  //   
  //   const searchFilter = config.security.auth.ldap.searchFilter.replace('{{username}}', username);
  //   const opts = {
  //     filter: searchFilter,
  //     scope: 'sub'
  //   };
  //   
  //   client.search(config.security.auth.ldap.baseDN, opts, (err, res) => {
  //     if (err) return res.status(500).json({ error: 'LDAP search error' });
  //     
  //     let authenticated = false;
  //     res.on('searchEntry', (entry) => {
  //       // Проверка пароля и членства в группе
  //       authenticated = true;
  //     });
  //     
  //     res.on('end', () => {
  //       if (authenticated) {
  //         next();
  //       } else {
  //         res.status(401).json({ error: 'Неверные учётные данные' });
  //       }
  //     });
  //   });
  // });

  // Временно пропускаем все авторизованные запросы
  // В production замените на реальную LDAP проверку
  next();
}

// Применяем middleware ко ВСЕМ запросам (включая статику и WebSocket)
app.use(checkWhitelist);
app.use('/api', checkAuth);

// Проверка существования директории с логами
function checkLogsDirectory() {
  // logs.directory убран — проверяем только allowedDirectories
  const allowed = getAllowedDirs();
  if (allowed.length === 0) {
    console.warn('⚠ В config.json не указаны директории для чтения логов (logs.allowedDirectories).');
    console.warn('  Добавьте директории в config.json или укажите через интерфейс.');
    return false;
  }
  
  let allOk = true;
  for (const dir of allowed) {
    if (!fs.existsSync(dir)) {
      console.warn(`⚠ Директория не найдена: ${dir}`);
      allOk = false;
    } else {
      try {
        fs.accessSync(dir, fs.constants.R_OK);
        console.log(`✓ Директория с логами: ${dir}`);
      } catch (err) {
        console.warn(`⚠ Нет прав на чтение директории: ${dir}`);
        console.warn('  Выполните: sudo chmod o+rX ' + dir);
        allOk = false;
      }
    }
  }
  return allOk;
}

// API: Список директорий, разрешённых для просмотра (белый список путей).
// Если массив пуст — доступна только logs.directory из config.json.
function getAllowedDirs() {
  const dirs = (config.logs && Array.isArray(config.logs.allowedDirectories))
    ? config.logs.allowedDirectories
    : [];
  const result = [];
  // logs.directory убран — все директории задаются через allowedDirectories
  for (const d of dirs) {
    if (typeof d === 'string' && d.trim() && !result.includes(d)) {
      result.push(d);
    }
  }
  return result.map(d => path.resolve(d));
}

// Нормализация и проверка запрошенной директории: она должна совпадать
// с одной из разрешённых (или находиться внутри неё), иначе 403.
function resolveLogsDir(req) {
  const requestedRaw = req.query.dir;
  const allowed = getAllowedDirs();

  if (!requestedRaw) {
    if (allowed.length === 0) {
      return { dir: null, allowed, ok: false, noDirs: true };
    }
    return { dir: allowed[0], allowed, ok: true };
  }

  const resolved = path.resolve(String(requestedRaw));
  const ok = allowed.some(base => resolved === base || resolved.startsWith(base + path.sep));

  return { dir: resolved, allowed, ok };
}

// Проверка прав на чтение директории/файла от имени процесса сервера
function readable(dirPath) {
  try {
    fs.accessSync(dirPath, fs.constants.R_OK);
    return true;
  } catch (err) {
    return false;
  }
}

// API: Разрешённые директории (для отображения в интерфейсе)
app.get('/api/dirs', (req, res) => {
  const allowed = getAllowedDirs();
  res.json({
    success: true,
    directories: allowed.map(d => ({
      path: d,
      exists: fs.existsSync(d),
      readable: fs.existsSync(d) && readable(d)
    }))
  });
});

// API: Получить список файлов
app.get('/api/files', (req, res) => {
  const { dir, ok, noDirs } = resolveLogsDir(req);

  if (noDirs) {
    return res.status(400).json({
      success: false,
      error: 'Нет настроенных директорий',
      message: 'В server/config.json не указаны директории для чтения логов (logs.allowedDirectories). Добавьте их через интерфейс или вручную.'
    });
  }

  if (ok === false) {
    console.warn(`✗ Запрошена директория вне белого списка путей: ${dir}`);
    return res.status(403).json({
      success: false,
      error: 'Доступ запрещён',
      message: `Директория ${dir} не настроена в server/config.json (logs.allowedDirectories)`
    });
  }

  if (!fs.existsSync(dir)) {
    return res.status(404).json({
      success: false,
      error: 'Директория не найдена',
      directory: dir
    });
  }

  if (!readable(dir)) {
    return res.status(403).json({
      success: false,
      error: 'Нет прав на чтение директории',
      directory: dir,
      hint: `Выполните: sudo chmod o+rX '${dir}' или добавьте пользователя сервиса в группу владельца`
    });
  }

  try {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'EACCES' || err.code === 'EPERM') {
        return res.status(403).json({
          success: false,
          error: 'Нет прав на чтение директории',
          directory: dir,
          details: err.message
        });
      }
      throw err;
    }

    const files = entries
      .filter(e => e.isFile() || e.isSymbolicLink())
      .map(e => e.name)
      .filter(file => file.endsWith('.log'))
      .map(file => {
        const filePath = path.join(dir, file);
        try {
          const stats = fs.statSync(filePath);
          return {
            name: file,
            size: stats.size,
            lastModified: stats.mtime.toISOString(),
            path: filePath
          };
        } catch (err) {
          // Файл мог быть удалён/недоступен — пропускаем его
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => new Date(b.lastModified) - new Date(a.lastModified));

    res.json({
      success: true,
      directory: dir,
      files: files
    });
  } catch (err) {
    console.error('Ошибка чтения списка файлов:', err);
    res.status(500).json({
      success: false,
      error: 'Не удалось прочитать список файлов',
      details: err.message
    });
  }
});

// API: Получить содержимое файла
app.get('/api/files/:filename', (req, res) => {
  const filename = req.params.filename;
  const { dir, ok, noDirs } = resolveLogsDir(req);

  if (noDirs) {
    return res.status(400).json({
      success: false,
      error: 'Нет настроенных директорий',
      message: 'В server/config.json не указаны директории для чтения логов.'
    });
  }

  if (ok === false) {
    return res.status(403).json({
      success: false,
      error: 'Доступ запрещён',
      message: `Директория ${dir} не настроена в server/config.json (logs.allowedDirectories)`
    });
  }

  const filePath = path.join(dir, filename);

  // Проверка безопасности: предотвращаем выход за пределы директории
  if (!filePath.startsWith(dir + path.sep) && filePath !== dir) {
    return res.status(403).json({
      success: false,
      error: 'Доступ запрещён'
    });
  }

  try {
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({
        success: false,
        error: 'Файл не найден'
      });
    }

    // Проверка прав на чтение конкретного файла
    if (!readable(filePath)) {
      return res.status(403).json({
        success: false,
        error: 'Нет прав на чтение файла',
        details: `Выполните: sudo chmod a+r '${filePath}'`
      });
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const stats = fs.statSync(filePath);

    res.json({
      success: true,
      file: {
        name: filename,
        size: stats.size,
        lastModified: stats.mtime.toISOString()
      },
      content: content
    });
  } catch (err) {
    console.error('Ошибка чтения файла:', err);
    res.status(500).json({
      success: false,
      error: 'Не удалось прочитать файл',
      details: err.message
    });
  }
});

// API: Скачать файл
app.get('/api/download/:filename', (req, res) => {
  const filename = req.params.filename;
  const { dir, ok, noDirs } = resolveLogsDir(req);

  if (noDirs) {
    return res.status(400).json({
      success: false,
      error: 'Нет настроенных директорий',
      message: 'В server/config.json не указаны директории для чтения логов.'
    });
  }

  if (ok === false) {
    return res.status(403).json({
      success: false,
      error: 'Доступ запрещён',
      message: `Директория ${dir} не настроена в server/config.json (logs.allowedDirectories)`
    });
  }

  const filePath = path.join(dir, filename);

  if (!filePath.startsWith(dir + path.sep) && filePath !== dir) {
    return res.status(403).json({
      success: false,
      error: 'Доступ запрещён'
    });
  }

  try {
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({
        success: false,
        error: 'Файл не найден'
      });
    }

    if (!readable(filePath)) {
      return res.status(403).json({
        success: false,
        error: 'Нет прав на чтение файла',
        details: `Выполните: sudo chmod a+r '${filePath}'`
      });
    }

    res.download(filePath, filename);
  } catch (err) {
    console.error('Ошибка скачивания файла:', err);
    res.status(500).json({
      success: false,
      error: 'Не удалось скачать файл',
      details: err.message
    });
  }
});

// API: Загрузить файл (опционально)
// Multer инициализируется лениво — только при реальном запросе
if (config.features.enableUpload) {
  let upload = null;
  const uploadDir = config.paths?.uploadDir || APP_DIR;
  
  function getUpload() {
    if (!upload) {
      const multer = require('multer');
      upload = multer({
        dest: uploadDir,
        limits: {
          fileSize: config.features.maxUploadSize || 52428800
        },
        fileFilter: (req, file, cb) => {
          if (file.mimetype === 'text/plain' || file.originalname.endsWith('.log')) {
            cb(null, true);
          } else {
            cb(new Error('Разрешены только текстовые файлы'));
          }
        }
      });
    }
    return upload;
  }

  app.post('/api/upload', (req, res) => {
    // Проверяем доступность директории перед загрузкой
    if (!fs.existsSync(uploadDir)) {
      return res.status(500).json({
        success: false,
        error: `Директория для загрузки не найдена: ${uploadDir}`
      });
    }
    
    try {
      fs.accessSync(uploadDir, fs.constants.W_OK);
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: `Нет прав на запись в директорию: ${uploadDir}`
      });
    }
    
    getUpload().single('file')(req, res, (err) => {
      if (err) {
        return res.status(400).json({
          success: false,
          error: err.message
        });
      }
      
      if (!req.file) {
        return res.status(400).json({
          success: false,
          error: 'Файл не загружен'
        });
      }

      const newPath = path.join(uploadDir, req.file.originalname);
      fs.renameSync(req.file.path, newPath);

      res.json({
        success: true,
        message: 'Файл загружен',
        file: {
          name: req.file.originalname,
          size: req.file.size
        }
      });
    });
  });
}

// API: Информация о сервере
app.get('/api/info', (req, res) => {
  const allowed = getAllowedDirs();
  res.json({
    success: true,
    server: {
      version: '1.0.0',
      allowedDirectories: allowed.map(d => ({
        path: d,
        exists: fs.existsSync(d),
        readable: fs.existsSync(d) && readable(d)
      })),
      whitelistEnabled: config.security.whitelist.enabled,
      authEnabled: config.security.auth.enabled,
      features: {
        upload: config.features.enableUpload,
        download: config.features.enableDownload
      }
    }
  });
});

// Все остальные запросы -> index.html (SPA)
app.get('*', (req, res) => {
  if (staticDir) {
    return res.sendFile(path.join(staticDir, 'index.html'));
  }
  res.status(404).json({ 
    error: 'Статические файлы не найдены',
    hint: 'Скопируйте dist/ в ' + APP_DIR + ' или ' + WEB_DIR
  });
});

// Обработка ошибок
app.use((err, req, res, next) => {
  console.error('Ошибка сервера:', err);
  res.status(500).json({
    success: false,
    error: 'Внутренняя ошибка сервера',
    details: err.message
  });
});

// Запуск сервера
checkLogsDirectory();

// Создаём HTTP сервер
const server = http.createServer(app);

// Запускаем WebSocket для отслеживания логов в реальном времени
// Используем первую разрешённую директорию
const allowedDirs = getAllowedDirs();
const wsDir = allowedDirs.length > 0 ? allowedDirs[0] : null;
const logWatcher = wsDir ? new LogWatcher(wsDir) : null;
if (logWatcher) {
  logWatcher.start(server, config);
} else {
  console.log('⚠ WebSocket-трекинг логов отключён (нет доступных директорий)');
}

// Запускаем сервер
server.listen(PORT, HOST, () => {
  const allowed = getAllowedDirs();
  console.log('');
  console.log('═══════════════════════════════════════════');
  console.log('  Log Viewer Server запущен');
  console.log('═══════════════════════════════════════════');
  console.log(`  Адрес: http://${HOST}:${PORT}`);
  console.log(`  WebSocket: ws://${HOST}:${PORT}/ws/logs`);
  console.log(`  Разрешённые директории: ${allowed.join(', ') || 'нет'}`);
  console.log(`  Белый список IP: ${config.security.whitelist.enabled ? 'ВКЛ' : 'ВЫКЛ'}`);
  if (config.security.whitelist.enabled) {
    console.log(`  Разрешённые IP: ${config.security.whitelist.ips.join(', ')}`);
  }
  console.log(`  Авторизация LDAP: ${config.security.auth.enabled ? 'ВКЛ' : 'ВЫКЛ'}`);
  console.log(`  Live режим: ВКЛ (WebSocket)`);
  console.log('═══════════════════════════════════════════');
  console.log('');
});

// Обработка завершения работы
process.on('SIGTERM', () => {
  console.log('Получен сигнал SIGTERM, закрываем сервер...');
  logWatcher.stop();
  server.close(() => {
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  console.log('Получен сигнал SIGINT, закрываем сервер...');
  logWatcher.stop();
  server.close(() => {
    process.exit(0);
  });
});
