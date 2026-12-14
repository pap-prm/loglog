#!/bin/bash
# build-rpm.sh — Сборка RPM-пакета ReadLog
# Запускать на машине С интернетом (РЕД ОС / CentOS / RHEL)

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${GREEN}=== Сборка RPM-пакета ReadLog ===${NC}"

# Проверка Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}Ошибка: Node.js не установлен!${NC}"
    echo "Установите: dnf install -y nodejs npm"
    exit 1
fi

echo -e "${YELLOW}Node.js: $(node --version) | npm: $(npm --version)${NC}"
echo ""

# Проверка rpmbuild
if ! command -v rpmbuild &> /dev/null; then
    echo -e "${YELLOW}rpmbuild не найден. Устанавливаем...${NC}"
    dnf install -y rpm-build 2>/dev/null || yum install -y rpm-build 2>/dev/null || {
        echo -e "${RED}Установите rpm-build вручную:${NC}"
        echo "  dnf install -y rpm-build"
        exit 1
    }
fi

# Чистим предыдущую сборку
echo -e "${YELLOW}[1/6] Подготовка окружения rpmbuild...${NC}"
mkdir -p ~/rpmbuild/{BUILD,RPMS,SOURCES,SPECS,SRPMS}

# Проверка node_modules
if [ ! -d "node_modules" ]; then
    echo -e "${YELLOW}[2/6] Установка зависимостей (npm install)...${NC}"
    npm install --production
    echo -e "${GREEN}✓ Зависимости установлены${NC}"
else
    echo -e "${GREEN}✓ node_modules уже присутствуют${NC}"
fi

# Сборка фронтенда
echo -e "${YELLOW}[3/6] Сборка фронтенда (npm run build)...${NC}"
npm run build
echo -e "${GREEN}✓ Фронтенд собран${NC}"

# Определяем переменные пакета
PACKAGE_NAME="readlog"
PACKAGE_VERSION="1.0.0"

# Создаём архив для SOURCES
SOURCE_ARCHIVE="${PACKAGE_NAME}-${PACKAGE_VERSION}.tar.gz"

# Создаём временную директорию для архива
TMPDIR=$(mktemp -d)
STAGING="$TMPDIR/${PACKAGE_NAME}-${PACKAGE_VERSION}"
mkdir -p "$STAGING"

# Копируем файлы проекта в временную директорию
cp -r server "$STAGING/"
cp -r dist "$STAGING/"
cp package.json "$STAGING/"
cp -r _rpm "$STAGING/"
cp -r node_modules "$STAGING/"
cp server/package.json "$STAGING/" 2>/dev/null || true
cp server/config.json "$STAGING/" 2>/dev/null || true
cp server/websocket.js "$STAGING/" 2>/dev/null || true
cp server/server.js "$STAGING/" 2>/dev/null || true

# Создаём архив с правильной вложенностью
tar -czf "${PACKAGE_NAME}-${PACKAGE_VERSION}.tar.gz" -C "$TMPDIR" "${PACKAGE_NAME}-${PACKAGE_VERSION}"
rm -rf "$TMPDIR"

# Копируем в SOURCES
cp "${PACKAGE_NAME}-${PACKAGE_VERSION}.tar.gz" ~/rpmbuild/SOURCES/
echo -e "${GREEN}✓ Архив создан: $SOURCE_ARCHIVE${NC}"

# Копируем spec-файл
cp readlog.spec ~/rpmbuild/SPECS/
echo -e "${GREEN}✓ Spec-файл скопирован${NC}"

# Сборка RPM
echo -e "${YELLOW}[5/6] Сборка RPM...${NC}"
cd ~/rpmbuild
rpmbuild -bb SPECS/readlog.spec 2>&1 | tee /tmp/rpm-build.log

if [ ${PIPESTATUS[0]} -ne 0 ]; then
    echo -e "${RED}✗ Сборка RPM не удалась! Логи:${NC}"
    tail -50 /tmp/rpm-build.log
    exit 1
fi

# Результат
echo -e "${YELLOW}[6/6] Результат${NC}"
echo ""
RPM_FILE=$(find ~/rpmbuild/RPMS -name "*.rpm" 2>/dev/null | head -1)
if [ -n "$RPM_FILE" ]; then
    echo -e "${GREEN}✓ RPM-пакет создан:${NC}"
    echo "  $RPM_FILE"
    echo ""
    echo "  Размер: $(du -h "$RPM_FILE" | cut -f1)"
    echo ""
    echo -e "${YELLOW}Установка на целевой сервер:${NC}"
    echo "  scp $RPM_FILE user@server:/tmp/"
    echo "  На сервере: sudo dnf install -y /tmp/$(basename $RPM_FILE)"
    echo ""
    echo -e "${YELLOW}После установки:${NC}"
    echo "  1. Отредактируйте конфиг: sudo nano /opt/readlog/config.json"
    echo "  2. Добавьте директории в logs.allowedDirectories"
    echo "  3. Перезапустите: sudo systemctl restart readlog"
    echo "  4. Откройте: http://$(hostname -I | awk '{print $1}')/readlog/"
else
    echo -e "${RED}✗ RPM-файл не найден!${NC}"
    ls -la ~/rpmbuild/RPMS/noarch/ 2>/dev/null || echo "  Директория RPMS не найдена"
    exit 1
fi

# Очистка исходного архива (оставляем только RPM)
rm -f "$SOURCE_ARCHIVE"

echo ""
echo -e "${GREEN}=== Готово! ===${NC}"
