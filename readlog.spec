Name:           readlog
Version:        1.0.0
Release:        1%{?dist}
Summary:        Log Viewer — веб-интерфейс для просмотра логов
License:        PROPRIETARY
#BuildArch:      noarch
Source0:        %{name}-%{version}.tar.gz

# Макросы путей

# Макросы путей
%global appdir /opt/readlog
%global webdir /var/www/html/readlog
%global port 5555
%global _missing_build_ids_terminate_build 0

BuildRequires:  nodejs >= 18
Requires:       nodejs >= 18
Requires:       httpd
AutoReqProv: no

# Исключаем автоматические зависимости от системных библиотек libc
%global __requires_exclude ^libc[.].*

%description
Log Viewer — веб-интерфейс для просмотра и мониторинга лог-файлов в реальном времени.
API-сервер на Node.js + фронтенд на React.

Поддерживает:
- Просмотр .log файлов
- Live-обновление через WebSocket
- Оффлайн-установку (все зависимости в пакете)
- Настройку разрешённых директорий через config.json



%prep
%setup -q -n %{name}-%{version}

%build
# Сборка не требуется — всё собирается на этапе подготовки

%install
rm -rf %{buildroot}

# Директория приложения
mkdir -p %{buildroot}%{appdir}

# Копируем серверный код
cp -a %{_builddir}/%{name}-%{version}/server/* %{buildroot}%{appdir}/
cp -a %{_builddir}/%{name}-%{version}/package.json %{buildroot}%{appdir}/
cp -a %{_builddir}/%{name}-%{version}/node_modules %{buildroot}%{appdir}/

# Копируем фронтенд
cp -a %{_builddir}/%{name}-%{version}/dist %{buildroot}%{appdir}/

# Копируем конфиг
cp -a %{_builddir}/%{name}-%{version}/server/config.json %{buildroot}%{appdir}/

# systemd-сервис
mkdir -p %{buildroot}/etc/systemd/system
cp -a %{_builddir}/%{name}-%{version}/_rpm/readlog.service %{buildroot}/etc/systemd/system/

# Apache-конфиг
mkdir -p %{buildroot}/etc/httpd/conf.d
cp -a %{_builddir}/%{name}-%{version}/_rpm/apache-logviewer.conf %{buildroot}/etc/httpd/conf.d/readlog.conf

%pre
# Создаём пользователя перед установкой
if ! id readlog &>/dev/null; then
    useradd -r -s /sbin/nologin -d %{appdir} readlog
fi

%post
# Перезагрузка systemd и Apache
systemctl daemon-reload 2>/dev/null || true

# Включаем сервис в автозагрузку
systemctl enable readlog 2>/dev/null || true

# Размещаем фронтенд в web-директорию
mkdir -p %{webdir}
cp -a %{appdir}/dist/* %{webdir}/ 2>/dev/null || true
chown -R root:apache %{webdir} 2>/dev/null || true
chmod -R 755 %{webdir} 2>/dev/null || true

# Перезагрузка Apache
systemctl restart httpd 2>/dev/null || true

# Настройка SELinux (если есть)
if command -v semanage &>/dev/null; then
    semanage fcontext -a -t usr_t '%{appdir}(/.*)?' 2>/dev/null || true
    semanage fcontext -a -t httpd_sys_content_t '%{webdir}(/.*)?' 2>/dev/null || true
    restorecon -Rv %{appdir} 2>/dev/null || true
    restorecon -Rv %{webdir} 2>/dev/null || true
    setsebool -P httpd_can_network_connect on 2>/dev/null || true
fi

# Настройка firewall (если есть)
if command -v firewall-cmd &>/dev/null; then
    firewall-cmd --permanent --add-port=%{port}/tcp 2>/dev/null || true
    firewall-cmd --permanent --add-service=http 2>/dev/null || true
    firewall-cmd --reload 2>/dev/null || true
fi

# Настройка прав на /var/log
chmod o+rX /var/log 2>/dev/null || true
usermod -aG adm readlog 2>/dev/null || true

%preun
if [ "$1" = "0" ]; then
    systemctl stop readlog 2>/dev/null || true
    systemctl disable readlog 2>/dev/null || true
fi

%postun
systemctl daemon-reload 2>/dev/null || true
if [ "$1" = "0" ]; then
    # При полном удалении — не удаляем пользователя и файлы логов
    :
fi

%files
%dir %{appdir}
%attr(0755,root,root) %{appdir}/server.js
%attr(0755,root,root) %{appdir}/websocket.js
%attr(0600,root,root) %{appdir}/config.json
%{appdir}/package.json
%{appdir}/node_modules
%{appdir}/dist
%{_sysconfdir}/systemd/system/readlog.service
%{_sysconfdir}/httpd/conf.d/readlog.conf

%changelog
* Thu Dec 10 2026 ReadLog Team - 1.0.0
- Initial release
- Offline installation with all dependencies
- WebSocket live update support
- Configurable log directories
