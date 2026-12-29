// Конфигурация
const API_URL = URL + '/api';
const shareToken = new URLSearchParams(window.location.search).get('share');

// Общие функции
function getToken() {
    return localStorage.getItem('token');
}

function isAuthenticated() {
    return !!getToken();
}

function logout() {
    localStorage.removeItem('token');
    localStorage.removeItem('username');
    window.location.href = './login.html';
}

async function apiRequest(endpoint, options = {}) {
    const token = getToken();
    const response = await fetch(`${API_URL}${endpoint}`, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(token && { 'Authorization': `Bearer ${token}` }),
            ...options.headers
        }
    });

    if (response.status === 401) {
        logout();
        throw new Error(t('common.error_unauthorized'));
    }

    return response;
}

async function fileUploadRequest(endpoint, options = {}) {
    const token = getToken();
    const response = await fetch(`${API_URL}${endpoint}`, {
        ...options,
        headers: {
            ...(token && { 'Authorization': `Bearer ${token}` }),
            ...options.headers
        }
    });

    if (response.status === 401) {
        throw new Error(t('common.error_unauthorized'));
    }

    return response;
}

function showMessage(message, type = 'error') {
    const container = document.querySelector('.system-message-container');
    if (!container) return;
    const messageDiv = document.createElement('div');
    messageDiv.className = type === 'error' ? 'error-message' : 'success-message';
    messageDiv.textContent = message;
    container.appendChild(messageDiv);
    setTimeout(() => messageDiv.remove(), 3000);
}

function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Проверка авторизации при загрузке страницы
function checkAuth() {
    if (!isAuthenticated() && !window.location.pathname.includes('login') &&
        !window.location.pathname.includes('register') && !window.location.pathname.includes('invite')) {
        window.location.href = './login.html';
    }
}

// Загрузка информации о пользователе
async function loadUserInfo() {
    const username = localStorage.getItem('username');
    if (username) {
        updateUserAvatar(username);
    } else {
        try {
            const token = getToken();
            if (token) {
                const payload = JSON.parse(atob(token.split('.')[1]));
                const usernameFromToken = payload.sub;
                localStorage.setItem('username', usernameFromToken);
                updateUserAvatar(usernameFromToken);
                return;
            }
        } catch (e) {}
        updateUserAvatar(null);
    }
}

// Обновление аватарки и выпадающего меню
function updateUserAvatar(username) {
    const avatarLetterElement = document.getElementById('avatarLetter');
    const userNameSpan = document.getElementById('userNameSpan');
    const userNameItem = userNameSpan ? userNameSpan.parentElement : null;
    const actionsContainer = document.getElementById('userDropdownActions');

    const isGuest = !isAuthenticated() || !username;

    if (avatarLetterElement) {
        avatarLetterElement.textContent = isGuest ? '👤' : username.charAt(0).toUpperCase();
    }

    if (userNameItem) {
        userNameItem.style.display = isGuest ? 'none' : 'block';
    }
    if (userNameSpan && !isGuest) {
        userNameSpan.textContent = username;
    }

    if (actionsContainer) {
        if (isGuest) {
            const shareParam = shareToken ? `?share=${encodeURIComponent(shareToken)}` : '';
            actionsContainer.innerHTML = `
                <div class="user-dropdown-login"
                     onclick="window.location.href='./login.html${shareParam}'; event.stopPropagation();">
                    ${escapeHtml(t('nav.login'))}
                </div>
                <div class="user-dropdown-register"
                     onclick="window.location.href='./register.html${shareParam}'; event.stopPropagation();">
                    ${escapeHtml(t('nav.register'))}
                </div>
            `;
        } else {
            actionsContainer.innerHTML = `
                <div class="user-dropdown-logout"
                     onclick="logout(); event.stopPropagation();">
                    ${escapeHtml(t('nav.logout'))}
                </div>
            `;
        }
    }
}

function toggleUserMenu() {
    const menu = document.getElementById('userDropdownMenu');
    if (menu) {
        menu.classList.toggle('active');
    }
}

document.addEventListener('click', function(event) {
    const userInfo = document.querySelector('.user-info');
    const menu = document.getElementById('userDropdownMenu');

    if (userInfo && menu && !userInfo.contains(event.target)) {
        menu.classList.remove('active');
    }
});

// ============ ИКОНКИ ============
function icon(name, className = 'ui-icon') {
    return `<img class="${className}" src="./icons/${name}.svg" alt="" draggable="false">`;
}

// ============ ВСПЛЫВАЮЩЕЕ ОКНО (меню и описания) ============
// Открыто всегда только одно.
let activePopup = null;

function closePopup() {
    if (!activePopup) return;
    activePopup.element.remove();
    activePopup = null;
}

/**
 * @param {HTMLElement} anchor — кнопка, рядом с которой открыть окно
 * @param {string} html — содержимое
 * @param {'menu'|'description'} kind
 */
function togglePopup(anchor, html, kind) {
    const sameButton = activePopup && activePopup.anchor === anchor;
    closePopup();
    if (sameButton) return;

    const element = document.createElement('div');
    element.className = `popup popup-${kind}`;
    element.innerHTML = html;
    // Нажатие по пункту меню или по описанию закрывает окно
    element.addEventListener('click', closePopup);
    document.body.appendChild(element);

    const rect = anchor.getBoundingClientRect();
    const gap = 4;
    const left = Math.max(12, rect.right - element.offsetWidth);
    let top = rect.bottom + gap;
    // Если снизу не помещается — открываем над кнопкой
    if (top + element.offsetHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - element.offsetHeight - gap);
    }
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;

    activePopup = { element, anchor, kind };
}

// Фаза перехвата: срабатывает раньше onclick карточки
document.addEventListener('click', (e) => {
    if (!activePopup) return;
    if (activePopup.element.contains(e.target) || activePopup.anchor.contains(e.target)) return;

    // Мимо меню — только закрываем. Мимо описания — закрываем, а нажатие работает как обычно
    if (activePopup.kind === 'menu') {
        e.preventDefault();
        e.stopPropagation();
    }
    closePopup();
}, true);

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closePopup();
});
window.addEventListener('resize', closePopup);
window.addEventListener('scroll', (e) => {
    if (activePopup && !activePopup.element.contains(e.target)) closePopup();
}, true);

// Кнопка «i». Без описания не выводится
function descriptionButton(description, onClick) {
    if (!description || !description.trim()) return '';
    const label = escapeHtml(t('common.description'));
    return `<button type="button" class="card-icon-btn" title="${label}" aria-label="${label}"
        onclick="event.stopPropagation(); ${onClick}">${icon('info')}</button>`;
}
