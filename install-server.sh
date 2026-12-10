#!/bin/bash
# install-server.sh - Установка сервера ReadLog на РЕД ОС
# Устанавливает API-сервер, веб-интерфейс и настраивает доступ к /var/log

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${GREEN}=== Установка сервера ReadLog ===${NC}"

# Проверка прав
if [ "$EUID" -ne 0 ]; then
    echo -e "${RED}Ошибка: скрипт должен быть запущен от root${NC}"
    exit 1
fi

# Читаем пути из config.json (если доступен)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_FILE="$SCRIPT_DIR/server/config.json"

if [ -f "$CONFIG_FILE" ] && command -v python3 &> /dev/null; then
    APP_DIR=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(c.get('paths',{}).get('appDir','/opt/readlog'))" 2>/dev/null || echo "/opt/readlog")
    LOG_DIR=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(c.get('paths',{}).get('logDir','/var/log/readlog'))" 2>/dev/null || echo "/var/log/readlog")
    WEB_DIR=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(c.get('paths',{}).get('webDir','/var/www/html/readlog'))" 2>/dev/null || echo "/var/www/html/readlog")
    SERVICE_USER=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(c.get('paths',{}).get('serviceUser','readlog'))" 2>/dev/null || echo "readlog")
    SERVICE_NAME=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(c.get('paths',{}).get('serviceName','readlog'))" 2>/dev/null || echo "readlog")
else
    # Дефолтные значения
    APP_DIR="/opt/readlog"
    LOG_DIR="/var/log/readlog"
    WEB_DIR="/var/www/html/readlog"
    SERVICE_USER="readlog"
    SERVICE_NAME="readlog"
fi

# Читаем разрешённые директории из config.json
ALLOWED_DIRS=$(python3 -c "import json; c=json.load(open('$CONFIG_FILE')); print(','.join(c.get('logs',{}).get('allowedDirectories',[])))" 2>/dev/null || echo "/var/log")

echo -e "${YELLOW}[1/9] Создание пользователя сервиса...${NC}"
if ! id "$SERVICE_USER" &>/dev/null; then
    useradd -r -s /sbin/nologin -d "$APP_DIR" "$SERVICE_USER"
    echo -e "${GREEN}✓ Пользователь $SERVICE_USER создан${NC}"
else
    echo -e "${GREEN}✓ Пользователь $SERVICE_USER уже существует${NC}"
fi

echo -e "${YELLOW}[2/9] Создание директорий...${NC}"
mkdir -p "$APP_DIR"
mkdir -p "$LOG_DIR"
mkdir -p "$WEB_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$LOG_DIR"
echo -e "${GREEN}✓ Директории созданы${NC}"

echo -e "${YELLOW}[3/9] Настройка прав на /var/log...${NC}"
# Даем пользователю readlog право читать /var/log
chmod o+rX /var/log
# Добавляем в группу adm (стандартная группа для чтения логов)
if ! id "$SERVICE_USER" &>/dev/null | grep -q adm; then
    usermod -aG adm "$SERVICE_USER" 2>/dev/null || true
fi
# Настраиваем ACL для автоматических прав на новые файлы
if command -v setfacl &> /dev/null; then
    setfacl -R -m u:$SERVICE_USER:rX /var/log 2>/dev/null || true
    setfacl -R -d -m u:$SERVICE_USER:rX /var/log 2>/dev/null || true
    echo -e "${GREEN}✓ ACL настроены для /var/log${NC}"
else
    echo -e "${YELLOW}⚠ setfacl не найден, используем базовые права${NC}"
fi
echo -e "${GREEN}✓ Права на /var/log настроены${NC}"

echo -e "${YELLOW}[4/9] Установка Node.js (если не установлен)...${NC}"
if ! command -v node &> /dev/null; then
    echo "Установка Node.js..."
    dnf install -y nodejs npm
    echo -e "${GREEN}✓ Node.js установлен${NC}"
else
    echo -e "${GREEN}✓ Node.js уже установлен: $(node --version)${NC}"
fi

echo -e "${YELLOW}[5/9] Копирование файлов сервера...${NC}"
# Копируем файлы из текущей директории в APP_DIR
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -d "$SCRIPT_DIR/server" ]; then
    cp -r "$SCRIPT_DIR/server/"* "$APP_DIR/"
elif [ -d "$APP_DIR/server" ]; then
    : # Уже скопировано
else
    echo -e "${RED}✗ Не найдена директория server/ для копирования${NC}"
    echo -e "${YELLOW}Убедитесь, что скрипт запущен из корня проекта${NC}"
    exit 1
fi
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
chmod 600 "$APP_DIR/config.json" 2>/dev/null || true
echo -e "${GREEN}✓ Файлы скопированы в $APP_DIR${NC}"

echo -e "${YELLOW}[6/9] Установка зависимостей Node.js...${NC}"
cd "$APP_DIR"
# Проверяем, есть ли уже node_modules
if [ -d "$APP_DIR/node_modules" ] && [ "$(ls -A "$APP_DIR/node_modules" 2>/dev/null)" ]; then
    echo -e "${GREEN}✓ node_modules уже присутствуют, пропускаем${NC}"
else
    sudo -u "$SERVICE_USER" npm install --production
    echo -e "${GREEN}✓ Зависимости установлены${NC}"
fi

echo -e "${YELLOW}[7/9] Копирование веб-файлов в $WEB_DIR...${NC}"
# Копируем dist/ если он есть
if [ -d "dist" ]; then
    cp -r dist/* "$WEB_DIR/"
    chown -R root:apache "$WEB_DIR"
    chmod -R 755 "$WEB_DIR"
    echo -e "${GREEN}✓ Веб-файлы скопированы в $WEB_DIR${NC}"
elif [ -d "$APP_DIR/dist" ]; then
    cp -r "$APP_DIR/dist/"* "$WEB_DIR/"
    chown -R root:apache "$WEB_DIR"
    chmod -R 755 "$WEB_DIR"
    echo -e "${GREEN}✓ Веб-файлы скопированы из $APP_DIR/dist${NC}"
else
    echo -e "${YELLOW}⚠ Папка dist/ не найдена. Веб-файлы не скопированы.${NC}"
    echo -e "${YELLOW}  Выполните 'npm run build' на машине разработки и скопируйте dist/ вручную${NC}"
fi

# Копирование конфига Apache
if [ -f "apache-logviewer.conf" ]; then
    cp apache-logviewer.conf /etc/httpd/conf.d/readlog.conf
    echo -e "${GREEN}✓ Конфиг Apache скопирован в /etc/httpd/conf.d/readlog.conf${NC}"
fi

echo -e "${YELLOW}[8/9] Создание systemd-сервиса...${NC}"
cat > /etc/systemd/system/${SERVICE_NAME}.service << EOF
[Unit]
Description=ReadLog — Log Viewer Server
After=network.target

[Service]
Type=simple
User=$SERVICE_USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node $APP_DIR/server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

# Логирование
StandardOutput=append:$LOG_DIR/server.log
StandardError=append:$LOG_DIR/error.log

# Безопасность
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable ${SERVICE_NAME}
echo -e "${GREEN}✓ Systemd-сервис создан и включён${NC}"

echo -e "${YELLOW}[9/9] Настройка firewall и SELinux...${NC}"
if command -v firewall-cmd &> /dev/null; then
    firewall-cmd --permanent --add-port=5555/tcp
    firewall-cmd --permanent --add-service=http
    firewall-cmd --reload
    echo -e "${GREEN}✓ Порты открыты в firewall${NC}"
else
    echo -e "${YELLOW}⚠ Firewall не настроен (firewall-cmd не найден)${NC}"
fi

# Настройка SELinux
if command -v semanage &> /dev/null; then
    echo -e "${YELLOW}Настройка SELinux...${NC}"
    semanage fcontext -a -t usr_t "$APP_DIR(/.*)?" 2>/dev/null || true
    semanage fcontext -a -t httpd_sys_content_t "$WEB_DIR(/.*)?" 2>/dev/null || true
    restorecon -Rv "$APP_DIR" 2>/dev/null || true
    restorecon -Rv "$WEB_DIR" 2>/dev/null || true
    # Разрешаем httpd/node подключаться к сети
    setsebool -P httpd_can_network_connect on 2>/dev/null || true
    setsebool -P nis_enabled on 2>/dev/null || true
    echo -e "${GREEN}✓ SELinux настроен${NC}"
fi

echo ""
echo "═══════════════════════════════════════════"
echo -e "${GREEN}✓ Установка завершена!${NC}"
echo "═══════════════════════════════════════════"
echo ""
echo "Директория приложения: $APP_DIR"
echo "Веб-файлы (Apache):    $WEB_DIR"
echo "Логи сервиса:          $LOG_DIR"
echo "Разрешённые директории: $ALLOWED_DIRS"
echo "Порт API:              $(python3 -c "import json; print(json.load(open('$CONFIG_FILE')).get('server',{}).get('port',5555))" 2>/dev/null || echo 5555)"
echo ""
echo -e "${YELLOW}Важно:${NC}"
echo "1. Отредактируйте конфигурацию:"
echo "   sudo nano $APP_DIR/config.json"
echo ""
echo "2. Укажите нужные директории с логами в \"allowedDirectories\":"
echo "   \"allowedDirectories\": [\"/var/log\", \"/var/log/journal\"]"
echo ""
echo "3. Настройте белый список IP:"
echo "   \"ips\": [\"192.168.1.0/24\", \"10.0.0.0/8\"]"
echo ""
echo "4. Запустите серверы:"
echo "   sudo systemctl start ${SERVICE_NAME}"
echo "   sudo systemctl start httpd"
echo ""
echo "5. Проверьте статус:"
echo "   sudo systemctl status ${SERVICE_NAME}"
echo "   sudo systemctl status httpd"
echo ""
echo -e "${YELLOW}Полезные команды:${NC}"
echo "  sudo systemctl start ${SERVICE_NAME}       # Запуск API сервера"
echo "  sudo systemctl stop ${SERVICE_NAME}        # Остановка"
echo "  sudo systemctl restart ${SERVICE_NAME}     # Перезапуск"
echo "  sudo systemctl status ${SERVICE_NAME}      # Статус"
echo "  sudo journalctl -u ${SERVICE_NAME} -f      # Логи systemd"
echo "  tail -f $LOG_DIR/server.log                # Логи приложения"
echo "  curl http://localhost:5555/api/info        # Проверка API"
echo ""
echo -e "${YELLOW}Доступ к веб-интерфейсу:${NC}"
echo "  http://$(hostname -I | awk '{print $1}')/readlog/"
echo ""
