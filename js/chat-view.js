/**
 * ChatView — переиспользуемый компонент панели чата/заметок.
 *
 * Не знает ничего про WebSocket и устройство карты.
 * Ссылки на маркеры хранят data-map-id и data-app-id. Страница карты передаёт колбэки
 * getMapId(), getMarkers() -> [{id, title}] и onOpenMarker(id) для маркеров текущей карты.
 * Все действия отдаёт наружу через колбэки.
 *
 * Использование:
 *   const view = new ChatView(rootEl, {
 *       currentUserId, currentRole, userIdToNick,
 *       onSendMessage:      (text, visibility) => {},
 *       onUpdateText:       (messageId, text) => {},
 *       onUpdateVisibility: (messageId, visibility) => {},
 *       onDeleteMessage:    (messageId) => {},
 *       onEditDescription:  (text) => {},
 *   });
 *   view.open(entity);
 *   view.setProjectContext(projectId, shareToken); // для внутренних ссылок
 * Зависит от глобальных URL, apiRequest, t(), escapeHtml из config/i18n/common.
 */
class ChatView {
    constructor(rootEl, options = {}) {
        this.root = rootEl;

        this.currentUserId  = options.currentUserId ?? null;
        this.currentRole    = options.currentRole   ?? 'READ_ONLY';
        this.userIdToNick   = options.userIdToNick  ?? new Map();

        this.onSendMessage       = options.onSendMessage       || (() => {});
        this.onUpdateText        = options.onUpdateText        || (() => {});
        this.onUpdateVisibility  = options.onUpdateVisibility  || (() => {});
        this.onDeleteMessage     = options.onDeleteMessage     || (() => {});
        this.onEditDescription   = options.onEditDescription   || (() => {});
        this.getMarkers          = options.getMarkers          || null;
        this.getMapId            = options.getMapId            || (() => null);
        this.onOpenMarker        = options.onOpenMarker        || (() => {});

        // Контекст проекта — для внутренних ссылок
        this.projectId  = options.projectId  ?? null;
        this.shareToken = options.shareToken ?? null;

        this.entity = null;
        this.newMessageVisibility = true;
        this.readOnly = false;
        this.showInputArea = true;

        this.staticFormatToolbar = null;
        this.formatToolbar = null;
        this._floatingTarget = null;
        this._lastFormatTarget = null;

        // Кэш списков карт/заметок проекта
        this._mapsCache = null;   // null = не загружено
        this._notesCache = null;
        this._mapsLoading = false;
        this._notesLoading = false;

        // ---- linkDialog ----
        this.linkDialog      = document.getElementById('linkDialog');
        this.linkDialogTitle = document.getElementById('linkDialogTitle');
        this.linkDialogUrl   = document.getElementById('linkDialogUrl');
        this.linkDialogText  = document.getElementById('linkDialogText');
        this.linkDialogOk    = document.getElementById('linkDialogOk');
        this.linkDialogCancel= document.getElementById('linkDialogCancel');
        this.linkDialogTabs  = this.linkDialog?.querySelectorAll('.link-dialog-tab');
        this.linkDialogPanes = this.linkDialog?.querySelectorAll('.link-dialog-pane');
        this.linkMapFilter   = document.getElementById('linkMapFilter');
        this.linkNoteFilter  = document.getElementById('linkNoteFilter');
        this.linkMapList     = document.getElementById('linkMapList');
        this.linkNoteList    = document.getElementById('linkNoteList');
        this.linkMarkerFilter = document.getElementById('linkMarkerFilter');
        this.linkMarkerList   = document.getElementById('linkMarkerList');
        this.linkMarkerMap    = document.getElementById('linkMarkerMap');
        this._markerCache     = new Map();   // mapId -> маркеры других карт

        // Состояние диалога
        this._linkDialogTab = 'url';          // 'url' | 'map' | 'note' | 'marker'
        this._linkSavedRange = null;
        this._linkSelectedMap = null;         // { id, title }
        this._linkSelectedNote = null;
        this._linkSelectedMarker = null;

        // ---- imageDialog ----
        this.imageDialog            = document.getElementById('imageUploadDialog');
        this.imageDialogTabs        = this.imageDialog?.querySelectorAll('.image-upload-tab');
        this.imageDialogPanes       = this.imageDialog?.querySelectorAll('.image-upload-pane');
        this.imageDialogUrl         = document.getElementById('imageUploadUrl');
        this.imageDialogFile        = document.getElementById('imageUploadFile');
        this.imageDialogPreviewWrap = document.getElementById('imageUploadPreviewWrap');
        this.imageDialogPreview     = document.getElementById('imageUploadPreview');
        this.imageDialogInfo        = document.getElementById('imageUploadInfo');
        this.imageDialogError       = document.getElementById('imageUploadError');
        this.imageDialogOk          = document.getElementById('imageUploadOk');
        this.imageDialogCancel      = document.getElementById('imageUploadCancel');

        this._imageDialogMode   = 'url';
        this._imageUploadFile   = null;
        this._imageUploadBusy   = false;
        this._imageSavedRange   = null;

        this._initDom();
        this._initEvents();
    }

    /* ============================ DOM ============================ */

    _initDom() {
        this.chatMessages  = this.root.querySelector('#chatMessages');
        this.chatInput     = this.root.querySelector('#chatInput');
        this.chatInputArea = this.root.querySelector('#chatInputArea');
        this.sendChatBtn   = this.root.querySelector('#sendChatBtn');
        this.visChatBtn    = this.root.querySelector('#visChatBtn');
        this.titleEl       = this.root.querySelector('#viewModalTitle');
        this.editBtn       = this.root.querySelector('#editViewModal');
        this.expandBtn     = this.root.querySelector('#expandViewModal');
        this.closeBtn      = this.root.querySelector('#closeViewModal');

        this.staticFormatToolbar = this.root.querySelector('#staticFormatToolbar');
        this.formatToolbar = document.getElementById('formatToolbar');

        this.messageMenu = document.createElement('div');
        this.messageMenu.className = 'context-menu note hidden';
        document.body.appendChild(this.messageMenu);
    }

    _initEvents() {
        this.sendChatBtn.addEventListener('click', () => this.send());
        this.visChatBtn.addEventListener('click', () => this._toggleNewMessageVisibility());
        if (this.closeBtn)  this.closeBtn.addEventListener('click', () => this.close());
        if (this.expandBtn) this.expandBtn.addEventListener('click', () => this._toggleSize());

        // Клик по картинке — открыть в новой вкладке
        this.chatMessages.addEventListener('click', (e) => {
            if (e.target.tagName === 'IMG') {
                window.open(e.target.src, '_blank', 'noopener');
            }
        });

        // Клик по кнопке-ссылке на карту/заметку
        this.chatMessages.addEventListener('click', (e) => {
            const btn = e.target.closest('.app-link-btn');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            // в режиме редактирования тап по кнопке не должен уводить со страницы
            e.preventDefault();   // в заголовке блока не переключаем его
            if (btn.closest('[contenteditable="true"]')) return;
            this._openAppLink(btn);
        });

        // Контекстное меню сообщений
        this.chatMessages.addEventListener('contextmenu', (e) => {
            const messageEl = e.target.closest('.chat-message');
            if (!messageEl) return;
            if (messageEl.querySelector('.chat-message-div')?.classList.contains('editing')) return;
            e.preventDefault();
            e.stopPropagation();
            this._showMessageMenu(
                e.clientX, e.clientY,
                messageEl.dataset.messageId,
                messageEl.dataset.markerId
            );
        });

        document.addEventListener('click', () => {
            this._closeMessageMenu();
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                this._closeMessageMenu();
                this._closeLinkDialog();
                this._closeImageDialog();
                this._hideFormatToolbar();
            }
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
                const active = document.activeElement;
                if (!active) return;
                const isEditable = active === this.chatInput || active.classList.contains('chat-text');
                if (!isEditable) return;
                if (e.key === 'b' || e.key === 'B') { e.preventDefault(); document.execCommand('bold'); }
                if (e.key === 'i' || e.key === 'I') { e.preventDefault(); document.execCommand('italic'); }
                if (e.key === 'u' || e.key === 'U') { e.preventDefault(); document.execCommand('underline'); }
            }
        });

        const handlePaste = (e) => {
            const target = e.target.nodeType === 3 ? e.target.parentElement : e.target;
            const editor = target.closest('[contenteditable="true"]');
            if (!editor) return;
            const html = e.clipboardData.getData('text/html');
            const text = e.clipboardData.getData('text/plain');
            // только файлы/картинки — оставляем поведение браузера
            if (!html && !text) return;
            e.preventDefault();
            this._insertPasted(html, text);
        };
        this.chatInput.addEventListener('paste', handlePaste);
        this.chatMessages.addEventListener('paste', handlePaste);

        // стрелка сворачиваемого блока в режиме редактирования
        const arrowTitle = (e) => {
            const title = e.target.closest?.('[contenteditable="true"] .fold-title');
            return title && e.clientX - title.getBoundingClientRect().left < 24 ? title : null;
        };
        for (const el of [this.chatInput, this.chatMessages]) {
            el.addEventListener('mousedown', (e) => { if (arrowTitle(e)) e.preventDefault(); });
            el.addEventListener('click', (e) => {
                const title = arrowTitle(e);
                if (!title) return;
                const fold = title.parentElement;
                const caretInside = fold.contains(window.getSelection().anchorNode);
                // курсор не должен оставаться в скрытом тексте
                if (fold.classList.toggle('collapsed') && caretInside) this._setCaret(title, true);
            });
        }

        // Enter / Backspace / Delete. beforeinput работает и на мобильных клавиатурах
        for (const el of [this.chatInput, this.chatMessages]) {
            el.addEventListener('beforeinput', (e) => this._handleBeforeInput(e));
            el.addEventListener('input', (e) => {
                if (e.inputType === 'insertParagraph') this._wrapLooseStart(e.target);
            });
            el.addEventListener('focusin', () => {
                document.execCommand('defaultParagraphSeparator', false, 'p');
            });
        }

        // Статичный тулбар
        if (this.staticFormatToolbar) {
            this.staticFormatToolbar.querySelectorAll('.format-btn').forEach(btn => {
                btn.addEventListener('mousedown', (e) => e.preventDefault());
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._applyFormat(btn.dataset.format);
                });
            });
        }

        // Всплывающий тулбар
        if (this.formatToolbar) {
            this.formatToolbar.querySelectorAll('.format-btn').forEach(btn => {
                btn.addEventListener('mousedown', (e) => e.preventDefault());
                btn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    this._applyFormat(btn.dataset.format, this._floatingTarget);
                });
            });
        }

        document.addEventListener('selectionchange', () => this._handleSelectionChange());

        document.addEventListener('focusin', (e) => {
            const t = e.target;
            if (!t) return;
            if (t === this.chatInput) {
                this._lastFormatTarget = this.chatInput;
                return;
            }
            if (t.classList?.contains('chat-text') && t.contentEditable === 'true') {
                this._lastFormatTarget = t;
            }
        });

        // ===== linkDialog =====
        if (this.linkDialog) {
            this.linkDialogTabs?.forEach(tab => {
                tab.addEventListener('click', () => this._switchLinkTab(tab.dataset.linkTab));
            });

            this.linkDialogUrl.addEventListener('input', () => this._updateLinkOkState());
            this.linkDialogText.addEventListener('input', () => this._updateLinkOkState());

            this.linkMapFilter.addEventListener('input', () => this._renderLinkList('map'));
            this.linkNoteFilter.addEventListener('input', () => this._renderLinkList('note'));
            this.linkMarkerFilter?.addEventListener('input', () => this._renderLinkList('marker'));
            this.linkMarkerMap?.addEventListener('change', () => {
                this._linkSelectedMarker = null;
                this._updateLinkOkState();
                this._showMarkersOfSelectedMap();
            });

            this.linkDialogOk.addEventListener('click', () => this._confirmLinkDialog());
            this.linkDialogCancel.addEventListener('click', () => this._closeLinkDialog());

            this.linkDialogUrl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !this.linkDialogOk.disabled) this._confirmLinkDialog();
                if (e.key === 'Escape') this._closeLinkDialog();
            });
            this.linkDialogText.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !this.linkDialogOk.disabled) this._confirmLinkDialog();
                if (e.key === 'Escape') this._closeLinkDialog();
            });

            this.linkDialog.addEventListener('mousedown', (e) => {
                if (e.target === this.linkDialog) this._closeLinkDialog();
            });
        }

        // ===== imageDialog =====
        if (this.imageDialog) {
            this.imageDialogTabs.forEach(tab => {
                tab.addEventListener('click', () => this._switchImageTab(tab.dataset.tab));
            });

            this.imageDialogUrl.addEventListener('input', () => this._updateImageOkState());

            this.imageDialogFile.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                await this._handleImageFileSelected(file);
            });

            this.imageDialogOk.addEventListener('click', () => this._confirmImageDialog());
            this.imageDialogCancel.addEventListener('click', () => this._closeImageDialog());

            this.imageDialogUrl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' && !this.imageDialogOk.disabled) {
                    this._confirmImageDialog();
                }
                if (e.key === 'Escape') this._closeImageDialog();
            });

            this.imageDialog.addEventListener('mousedown', (e) => {
                if (e.target === this.imageDialog && !this._imageUploadBusy) {
                    this._closeImageDialog();
                }
            });
        }
    }

    /* ======================== Публичное API ====================== */

    /**
     * Устанавливает контекст проекта для внутренних ссылок.
     * Можно вызывать повторно — при смене проекта кэш сбрасывается.
     */
    setProjectContext(projectId, shareToken) {
        const changed = (this.projectId !== projectId) || (this.shareToken !== shareToken);
        this.projectId  = projectId ?? null;
        this.shareToken = shareToken ?? null;
        if (changed) {
            this._mapsCache = null;
            this._notesCache = null;
        }
    }

    open(entity) {
        this.entity = entity;
        this.setTitle(entity.title || '');
        this.renderMessages();
    }

    close() {
        this._hideFormatToolbar();
        this._closeMessageMenu();
        this._closeLinkDialog();
        this._closeImageDialog(true);
        if (typeof this.onClose === 'function') this.onClose();
        else this.root.classList.add('hidden');
    }

    setTitle(title) {
        if (!this.titleEl) return;
        this.titleEl.textContent = title || t('chat.default_title');
        this.titleEl.title = this.titleEl.textContent;
    }

    setReadOnly(readOnly) {
        this.readOnly = !!readOnly;
        if (this.chatInputArea) this.chatInputArea.classList.toggle('hidden', this.readOnly);
        if (this.editBtn)       this.editBtn.classList.toggle('hidden', this.readOnly);
    }

    setShowInputArea(show) {
        this.showInputArea = !!show;
        if (this.chatInputArea) this.chatInputArea.classList.toggle('hidden', !show);
    }

    setNewMessageVisibility(visible) {
        this.newMessageVisibility = !!visible;
        this._updateVisBtn();
    }

    renderMessages() {
        if (!this.chatMessages) return;
        this.chatMessages.innerHTML = '';
        const entity = this.entity;
        if (!entity) return;
        if (entity.description) this._appendDescription(entity.description);
        if (!entity.messages || entity.messages.length === 0) {
            if (!entity.description) {
                this.chatMessages.innerHTML = `<div class="chat-empty">${escapeHtml(t('chat.empty'))}</div>`;
            }
            return;
        }
        entity.messages.forEach(m => this._appendMessage(m));
        this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
    }

    hasMessage(messageId) {
        return !!this.chatMessages.querySelector(`.chat-message[data-message-id="${messageId}"]`);
    }

    appendMessage(msg) {
        if (!this.chatMessages) return;
        if (msg.id && this.chatMessages.querySelector(`.chat-message[data-message-id="${msg.id}"]`)) return;
        const empty = this.chatMessages.querySelector('.chat-empty');
        if (empty) empty.remove();
        this._appendMessage(msg);
        if (this.entity && this._isMessageVisible(msg)) {
            this.entity.messages ||= [];
            if (!this.entity.messages.some(m => m.id === msg.id)) this.entity.messages.push(msg);
        }
        this.chatMessages.scrollTop = this.chatMessages.scrollHeight;
    }

    updateMessage(msg) {
        if (!this.chatMessages) return false;
        const messageEl = this.chatMessages.querySelector(`.chat-message[data-message-id="${msg.id}"]`);
        if (!messageEl) return false;
        const messageDiv = messageEl.querySelector('.chat-message-div');
        if (!messageDiv) return false;
        const textSpan = messageDiv.querySelector('.chat-text');
        if (!textSpan) return false;

        messageDiv.classList.remove('editing');
        messageDiv.classList.toggle('invisible', !msg.visibility);
        textSpan.classList.toggle('invisible', !msg.visibility);

        const btnsContainer = messageEl.querySelector('.message-edit-buttons-container');
        if (btnsContainer) btnsContainer.remove();

        textSpan.contentEditable = 'false';
        textSpan.innerHTML = this.linkify(msg.text);

        if (this._lastFormatTarget === textSpan) {
            this._lastFormatTarget = this.chatInput;
        }

        const bottom = messageDiv.querySelector('.chat-bottom');
        if (bottom) {
            const authorSpan = bottom.querySelector('.chat-author, .chat-author-me');
            if (authorSpan) {
                const author = this.userIdToNick.get(msg.userId);
                authorSpan.textContent = author || '';
                authorSpan.className = `chat-author${msg.userId === this.currentUserId ? '-me' : ''}`;
            }
            const timeSpan = bottom.querySelector('.chat-time');
            if (timeSpan) timeSpan.textContent = msg.createdAt || '';
        }

        const msgEntity = this.entity?.messages?.find(m => String(m.id) === String(msg.id));
        if (msgEntity) {
            msgEntity.visibility = msg.visibility;
            msgEntity.text = msg.text;
        }
        return true;
    }

    removeMessage(messageId) {
        const el = this.chatMessages.querySelector(`.chat-message[data-message-id="${messageId}"]`);
        if (el) el.remove();
        this.entity.messages = this.entity.messages.filter(m => m.id !== messageId);
        if (this.chatMessages.children.length === 0) {
            this.chatMessages.innerHTML = `<div class="chat-empty">${escapeHtml(t('chat.empty'))}</div>`;
        }
    }

    focusInput() {
        if (this.chatInput) {
            this.chatInput.focus();
            this._lastFormatTarget = this.chatInput;
        }
    }

    /* ====================== Отправка ====================== */

    send() {
        if (!this.chatInput || this.readOnly) return;
        const raw = this.chatInput.innerHTML.trim();
        if (!raw) return;
        const text = this.sanitizeHtml(raw);
        if (!this._hasMeaningfulContent(text)) return;

        this.onSendMessage(text, this.newMessageVisibility);
        this._clearInput();
        this._hideFormatToolbar();
        this._lastFormatTarget = this.chatInput;
    }

    _hasMeaningfulContent(html) {
        // пусто, если после удаления пустых абзацев/br/nbsp/zero-width ничего нет
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        // кнопки-ссылки считаем содержимым
        if (tmp.querySelector('.app-link-btn')) return true;
        if (tmp.querySelector('img')) return true; 
        const text = tmp.textContent.replace(/[\s\u200B]/g, '');
        return text.length > 0;
    }

    _clearInput() {
        if (this.chatInput) this.chatInput.innerHTML = '';
    }

    /* ====================== Рендер ====================== */

    _appendDescription(html) {
        const div = document.createElement('div');
        div.className = 'chat-message';
        const messageDiv = document.createElement('div');
        messageDiv.className = 'chat-message-div';
        const textSpan = document.createElement('div');
        textSpan.className = 'chat-text';
        textSpan.innerHTML = this.linkify(html);
        messageDiv.appendChild(textSpan);
        div.appendChild(messageDiv);
        this.chatMessages.appendChild(div);
    }

    _appendMessage(msg) {
        if (!this._isMessageVisible(msg)) return;
        const div = document.createElement('div');
        div.className = 'chat-message';
        div.setAttribute('data-message-id', msg.id);
        div.setAttribute('data-marker-id', this.entity?.id ?? '');

        const messageDiv = document.createElement('div');
        messageDiv.className = `chat-message-div${msg.visibility ? '' : ' invisible'}`;

        const textSpan = document.createElement('div');
        textSpan.className = `chat-text${msg.visibility ? '' : ' invisible'}`;
        textSpan.innerHTML = this.linkify(msg.text);
        messageDiv.appendChild(textSpan);

        const bottom = document.createElement('div');
        bottom.className = 'chat-bottom';

        const author = this.userIdToNick.get(msg.userId);
        const authorSpan = document.createElement('span');
        authorSpan.className = `chat-author${msg.userId === this.currentUserId ? '-me' : ''}`;
        authorSpan.textContent = author || '';
        bottom.appendChild(authorSpan);

        const timeSpan = document.createElement('div');
        timeSpan.className = 'chat-time';
        timeSpan.textContent = msg.createdAt || '';
        bottom.appendChild(timeSpan);

        messageDiv.appendChild(bottom);
        div.appendChild(messageDiv);
        this.chatMessages.appendChild(div);
    }

    _isMessageVisible(msg) {
        if (msg.visibility) return true;
        if (this.currentRole === 'ADMIN') return true;
        return msg.userId === this.currentUserId;
    }

    /* ================= Контекстное меню ================= */

    _showMessageMenu(x, y, messageId, markerId) {
        const msg = this.entity?.messages?.find(m => String(m.id) === String(messageId));
        if (!msg) return;
        if (msg.userId !== this.currentUserId && this.currentRole !== 'ADMIN') return;

        this.messageMenu.innerHTML = '';
        this.messageMenu.style.left = x + 'px';
        this.messageMenu.style.top  = y + 'px';
        this.messageMenu.classList.remove('hidden');

        const items = [
            { icon: 'edit', text: t('chat.menu_edit'),   action: () => this._editMessage(msg.id, markerId) },
            {
                icon: msg.visibility ? 'eye-off' : 'eye',
                text: msg.visibility ? t('chat.menu_hide') : t('chat.menu_show'),
                action: () => this.onUpdateVisibility(msg.id, !msg.visibility),
            },
            { icon: 'trash', text: t('chat.menu_delete'), action: () => this.onDeleteMessage(msg.id) },
        ];

        items.forEach(item => {
            const el = document.createElement('div');
            el.className = 'context-menu-item';
            el.innerHTML = `<span data-icon="${item.icon}"></span> ${escapeHtml(item.text)}`;
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                item.action();
                this._closeMessageMenu();
            });
            this.messageMenu.appendChild(el);
        });

        const rect = this.messageMenu.getBoundingClientRect();
        if (rect.right > window.innerWidth)  this.messageMenu.style.left = (x - rect.width) + 'px';
        if (rect.bottom > window.innerHeight) this.messageMenu.style.top  = (y - rect.height) + 'px';
    }

    _closeMessageMenu() {
        if (this.messageMenu) this.messageMenu.classList.add('hidden');
    }

    _editMessage(messageId, markerId) {
        const messageEl = this.chatMessages.querySelector(`.chat-message[data-message-id="${messageId}"]`);
        if (!messageEl) return;
        const messageDiv = messageEl.querySelector('.chat-message-div');
        if (!messageDiv) return;
        const msg = this.entity?.messages?.find(m => m.id === messageId);
        if (!msg) return;
        const textSpan = messageDiv.querySelector('.chat-text');
        if (!textSpan) return;

        messageDiv.classList.add('editing');

        const btnsContainer = document.createElement('div');
        btnsContainer.className = 'message-edit-buttons-container';
        const btns = document.createElement('div');
        btns.className = 'message-edit-buttons';

        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'message-edit-cancel icon-btn';
        cancelBtn.dataset.icon = 'x';
        cancelBtn.title = t('chat.edit_cancel_title');

        const saveBtn = document.createElement('button');
        saveBtn.className = 'message-edit-save icon-btn confirm';
        saveBtn.dataset.icon = 'check';
        saveBtn.title = t('chat.edit_save_title');

        const prevText = textSpan.innerHTML;
        textSpan.contentEditable = 'true';
        // блоки остаются в том же состоянии, в каком были в сообщении
        const wasOpen = [...textSpan.querySelectorAll('details')].map(d => d.open);
        textSpan.innerHTML = this._toEditorHtml(this.linkify(msg.text));
        textSpan.querySelectorAll('.fold-block').forEach((fold, i) => fold.classList.toggle('collapsed', !wasOpen[i]));

        cancelBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._hideFormatToolbar();
            this._removeEditBtns(messageId, prevText);
        });

        saveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._hideFormatToolbar();
            const newHtml = this.sanitizeHtml(textSpan.innerHTML).trim();
            if (!this._hasMeaningfulContent(newHtml)) { this._removeEditBtns(messageId, prevText); return; }
            this.onUpdateText(messageId, newHtml);
        });

        btns.appendChild(cancelBtn);
        btns.appendChild(saveBtn);
        btnsContainer.appendChild(btns);
        messageEl.appendChild(btnsContainer);

        textSpan.focus();
        this._placeCaretAtEnd(textSpan);
        this._lastFormatTarget = textSpan;
    }

    _removeEditBtns(messageId, prevText) {
        const messageEl = this.chatMessages.querySelector(`.chat-message[data-message-id="${messageId}"]`);
        if (!messageEl) return;
        const messageDiv = messageEl.querySelector('.chat-message-div');
        if (messageDiv) messageDiv.classList.remove('editing');
        const btnsContainer = messageEl.querySelector('.message-edit-buttons-container');
        if (btnsContainer) btnsContainer.remove();
        const textSpan = messageDiv?.querySelector('.chat-text');
        if (!textSpan) return;
        textSpan.contentEditable = 'false';
        textSpan.innerHTML = prevText;

        if (this._lastFormatTarget === textSpan) {
            this._lastFormatTarget = this.chatInput;
        }
    }

    /* =============== Кнопка видимости нового =============== */

    _toggleNewMessageVisibility() {
        this.newMessageVisibility = !this.newMessageVisibility;
        this._updateVisBtn();
    }

    _updateVisBtn() {
        if (!this.visChatBtn) return;
        this.visChatBtn.className = this.newMessageVisibility
            ? 'visible-message-btn'
            : 'invisible-message-btn';
        this.visChatBtn.title = this.newMessageVisibility
            ? t('chat.visibility_all_title')
            : t('chat.visibility_me_title');
    }

    /* ================== Форматирование ================== */

    _handleSelectionChange() {
        if (!this.formatToolbar) return;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
            this._hideFormatToolbar();
            return;
        }
        const range = sel.getRangeAt(0);
        const container = range.commonAncestorContainer;
        const el = container.nodeType === 3 ? container.parentElement : container;

        const editingText = el.closest?.('.chat-text[contenteditable="true"]');
        if (!editingText || editingText === this.chatInput) {
            this._hideFormatToolbar();
            return;
        }

        this._floatingTarget = editingText;

        const rect = range.getBoundingClientRect();
        if (!rect.width && !rect.height) {
            this._hideFormatToolbar();
            return;
        }

        this.formatToolbar.classList.remove('hidden');
        const tbRect = this.formatToolbar.getBoundingClientRect();
        let left = rect.left + rect.width / 2 - tbRect.width / 2;
        let top  = rect.top - tbRect.height - 8;
        left = Math.max(8, Math.min(left, window.innerWidth - tbRect.width - 8));
        if (top < 8) top = rect.bottom + 8;
        this.formatToolbar.style.left = left + 'px';
        this.formatToolbar.style.top  = top + 'px';
    }

    _hideFormatToolbar() {
        if (this.formatToolbar) this.formatToolbar.classList.add('hidden');
        this._floatingTarget = null;
    }

    _applyFormat(format, target) {
        if (!target) {
            target = this._lastFormatTarget;
            if (
                !target ||
                (target !== this.chatInput &&
                    (!target.isConnected || target.contentEditable !== 'true'))
            ) {
                target = this.chatInput;
            }
            this._lastFormatTarget = target;
        }
        if (!target) return;
        target.focus();

        switch (format) {
            case 'bold':      document.execCommand('bold'); break;
            case 'italic':    document.execCommand('italic'); break;
            case 'underline': document.execCommand('underline'); break;
            case 'quote': this._toggleQuote(target); break;
            case 'fold':  this._toggleFold(target); break;
            case 'ul':    document.execCommand('insertUnorderedList'); break;
            case 'ol':    document.execCommand('insertOrderedList'); break;
            case 'link':  this._openLinkDialog(); return;
            case 'image': this._openImageDialog(); return;
            case 'copy':  document.execCommand('copy'); this._hideFormatToolbar(); return;
            case 'cut':   document.execCommand('cut');  this._hideFormatToolbar(); return;
            case 'paste':
                this._pasteFromClipboard();
                return;
            case 'clear': document.execCommand('removeFormat'); break;
        }
        this._hideFormatToolbar();
    }

    /* ================ Диалог ссылки (3 вкладки) ================ */

    _openLinkDialog() {
        const sel = window.getSelection();
        let selectedText = '';
        if (sel && sel.rangeCount > 0) {
            this._linkSavedRange = sel.getRangeAt(0).cloneRange();
            selectedText = sel.toString().trim();
        } else {
            this._linkSavedRange = null;
        }

        this._linkSelectedMap  = null;
        this._linkSelectedNote = null;
        this._linkSelectedMarker = null;
        if (this.linkMarkerFilter) this.linkMarkerFilter.value = '';
        this._markerCache.clear();   // при каждом открытии берём свежие маркеры

        if (this.linkDialogUrl)  this.linkDialogUrl.value  = '';
        if (this.linkDialogText) this.linkDialogText.value = selectedText;  // ← вернули
        if (this.linkMapFilter)  this.linkMapFilter.value  = '';
        if (this.linkNoteFilter) this.linkNoteFilter.value = '';

        this._switchLinkTab('url');
        this.linkDialog.classList.remove('hidden');
        this._hideFormatToolbar();
        setTimeout(() => {
            this.linkDialogUrl?.focus();
        }, 50);
    }

    _switchLinkTab(tab) {
        this._linkDialogTab = tab;

        this.linkDialogTabs?.forEach(t => {
            t.classList.toggle('active', t.dataset.linkTab === tab);
        });
        this.linkDialogPanes?.forEach(p => {
            p.classList.toggle('hidden', p.dataset.linkPane !== tab);
        });

        if (tab === 'map') {
            this._ensureAppList('map').then(() => this._renderLinkList('map'));
            setTimeout(() => this.linkMapFilter?.focus(), 30);
        } else if (tab === 'note') {
            this._ensureAppList('note').then(() => this._renderLinkList('note'));
            setTimeout(() => this.linkNoteFilter?.focus(), 30);
        } else if (tab === 'marker') {
            this._openMarkerTab();
            setTimeout(() => this.linkMarkerFilter?.focus(), 30);
        } else {
            setTimeout(() => this.linkDialogUrl?.focus(), 30);
        }

        this._updateLinkOkState();
    }

    _updateLinkOkState() {
        if (!this.linkDialogOk) return;
        let enabled = false;
        if (this._linkDialogTab === 'url') {
            enabled = !!this.linkDialogUrl.value.trim();
        } else if (this._linkDialogTab === 'map') {
            enabled = !!this._linkSelectedMap;
        } else if (this._linkDialogTab === 'note') {
            enabled = !!this._linkSelectedNote;
        } else if (this._linkDialogTab === 'marker') {
            enabled = !!this._linkSelectedMarker;
        }
        this.linkDialogOk.disabled = !enabled;
    }

    /* ---------- загрузка списков карт/заметок ---------- */

    _ensureAppList(type) {
        if (!this.projectId) {
            // Нет контекста проекта — считаем список пустым
            return Promise.resolve([]);
        }
        if (type === 'map') {
            if (this._mapsCache) return Promise.resolve(this._mapsCache);
            if (this._mapsLoading) return this._mapsPromise || Promise.resolve([]);
        } else if (type === 'note') {
            if (this._notesCache) return Promise.resolve(this._notesCache);
            if (this._notesLoading) return this._notesPromise || Promise.resolve([]);
        }

        const endpoint = type === 'map'
            ? `/projects/${this.projectId}/maps`
            : `/projects/${this.projectId}/notes`;
        const url = endpoint + (this.shareToken ? `?share=${this.shareToken}` : '');

        if (type === 'map') this._mapsLoading = true;
        else                this._notesLoading = true;

        const p = apiRequest(url)
            .then(res => {
                if (!res.ok) throw new Error('bad response');
                return res.json();
            })
            .then(data => {
                // Терпимо к разным форматам: массив, { maps }, { notes }
                let list = [];
                if (Array.isArray(data)) list = data;
                else if (Array.isArray(data.maps))  list = data.maps;
                else if (Array.isArray(data.notes)) list = data.notes;

                const normalized = list.map(x => ({
                    id: x.id,
                    title: x.title || ''
                }));

                if (type === 'map') this._mapsCache = normalized;
                else                this._notesCache = normalized;
                return normalized;
            })
            .catch(err => {
                console.error('Failed to load app list:', err);
                if (type === 'map') this._mapsCache = [];
                else                this._notesCache = [];
                return [];
            })
            .finally(() => {
                if (type === 'map') this._mapsLoading = false;
                else                this._notesLoading = false;
            });

        if (type === 'map') this._mapsPromise = p;
        else                this._notesPromise = p;
        return p;
    }

    /* ---------- маркеры: сначала карта, потом маркер ---------- */

    async _openMarkerTab() {
        const select = this.linkMarkerMap;
        if (!select) return;
        this.linkMarkerList.innerHTML =
            `<div class="link-dialog-list-empty">${escapeHtml(t('chat.link_loading'))}</div>`;

        const current = this.getMapId();
        const maps = [...await this._ensureAppList('map')];
        if (current && !maps.some(m => m.id === current)) maps.unshift({ id: current, title: '' });

        // по умолчанию: уже выбранная карта, текущая или первая в списке
        const previous = Number(select.value);
        select.replaceChildren(...maps.map(m => new Option(this._appLinkLabel('map', m), m.id)));
        select.value = String([previous, current, maps[0]?.id].find(id => maps.some(m => m.id === id)) ?? '');
        select.classList.toggle('hidden', !maps.length);

        await this._showMarkersOfSelectedMap();
    }

    async _showMarkersOfSelectedMap() {
        const mapId = Number(this.linkMarkerMap.value);
        const message = (key) => {
            this.linkMarkerList.innerHTML =
                `<div class="link-dialog-list-empty">${escapeHtml(t(key))}</div>`;
        };
        if (!mapId) { message('chat.link_map_empty'); return; }

        if (mapId !== this.getMapId() && !this._markerCache.has(mapId)) {
            message('chat.link_loading');
            try {
                this._markerCache.set(mapId, await this._loadMarkers(mapId));
            } catch (e) {
                console.error('Failed to load markers:', e);
                if (Number(this.linkMarkerMap.value) === mapId) message('common.error_connection');
                return;
            }
        }
        // пока грузили, могли выбрать другую карту
        if (Number(this.linkMarkerMap.value) === mapId) this._renderLinkList('marker');
    }

    /** Скрытые маркеры отфильтровывает сервер. */
    async _loadMarkers(mapId) {
        const share = this.shareToken ? `?share=${this.shareToken}` : '';
        const response = await apiRequest(`/maps/${mapId}/markers`); //only for editors, no access by share token
        if (!response.ok) throw new Error('bad response');
        const data = await response.json();
        return data.map(m => ({ id: m.id, title: m.title || '' }));
    }

    _renderLinkList(type) {
        const listEl   = { map: this.linkMapList, note: this.linkNoteList, marker: this.linkMarkerList }[type];
        const filterEl = { map: this.linkMapFilter, note: this.linkNoteFilter, marker: this.linkMarkerFilter }[type];
        if (!listEl) return;

        const message = (key) =>
            `<div class="link-dialog-list-empty">${escapeHtml(t(key))}</div>`;

        let cache;
        if (type === 'marker') {
            const mapId = Number(this.linkMarkerMap?.value);
            if (mapId && mapId === this.getMapId()) cache = this.getMarkers();
            else cache = this._markerCache.get(mapId);
            if (!cache) return;   // ещё грузится
        } else {
            cache = type === 'map' ? this._mapsCache : this._notesCache;
            const loading = type === 'map' ? this._mapsLoading : this._notesLoading;
            if (loading || cache === null) {
                listEl.innerHTML = message('chat.link_loading');
                return;
            }
        }

        const q = (filterEl?.value || '').trim().toLowerCase();
        const filtered = q
            ? cache.filter(item => this._appLinkLabel(type, item).toLowerCase().includes(q))
            : cache;

        if (filtered.length === 0) {
            listEl.innerHTML = message(`chat.link_${type}_empty`);
            return;
        }

        const selected = this._getSelectedLink(type);

        listEl.innerHTML = '';
        filtered.forEach(item => {
            const row = document.createElement('div');
            row.className = 'link-dialog-item';
            if (selected && selected.id === item.id) row.classList.add('selected');
            row.textContent = this._appLinkLabel(type, item);
            row.title = row.textContent;
            row.addEventListener('click', () => {
                if (type === 'map')       this._linkSelectedMap    = item;
                else if (type === 'note') this._linkSelectedNote   = item;
                else                      this._linkSelectedMarker = item;
                this._renderLinkList(type);
                this._updateLinkOkState();
            });
            listEl.appendChild(row);
        });
    }

    _getSelectedLink(type) {
        return { map: this._linkSelectedMap, note: this._linkSelectedNote, marker: this._linkSelectedMarker }[type];
    }

    _appLinkLabel(type, item) {
        return item.title || t(`chat.app_link_${type}_default`, { id: item.id });
    }

    /* ---------- вставка ---------- */

    _confirmLinkDialog() {
        if (this._linkDialogTab === 'url') {
            const url = this.linkDialogUrl.value.trim();
            if (!url) return;
            const text = this.linkDialogText.value.trim() || url;
            const a = document.createElement('a');
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = text;
            this._insertNodeAtLinkRange(a);
        } else if (this._getSelectedLink(this._linkDialogTab)) {
            this._insertAppLinkButton(this._linkDialogTab, this._getSelectedLink(this._linkDialogTab));
        } else {
            return;
        }
        this._closeLinkDialog();
    }

    _insertAppLinkButton(type, item) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'app-link-btn';
        btn.dataset.appType = type;
        btn.dataset.appId   = String(item.id);
        if (type === 'marker') btn.dataset.mapId = this.linkMarkerMap.value;
        btn.setAttribute('contenteditable', 'false');

        const custom = (this.linkDialogText.value || '').trim();
        btn.textContent = custom || this._appLinkLabel(type, item);

        this._insertNodeAtLinkRange(btn);
    }

    _insertNodeAtLinkRange(node) {
        // Пытаемся вставить в сохранённый range
        const range = this._linkSavedRange;
        if (range) {
            try {
                if (range.startContainer.isConnected && this._isInEditor(range.startContainer)) {
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(range);
                    range.deleteContents();
                    range.insertNode(node);

                    // Ставим курсор после вставленного узла
                    const after = document.createTextNode('\u00A0');
                    if (node.parentNode) {
                        node.parentNode.insertBefore(after, node.nextSibling);
                        const newRange = document.createRange();
                        newRange.setStartAfter(after);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                    return;
                }
            } catch (e) {
                console.warn('Failed to insert at saved link range:', e);
            }
        }

        // Fallback — в последнюю активную цель или chatInput
        const target = (this._lastFormatTarget &&
            this._lastFormatTarget.isConnected &&
            (this._lastFormatTarget === this.chatInput ||
             this._lastFormatTarget.contentEditable === 'true'))
            ? this._lastFormatTarget
            : this.chatInput;

        if (target) {
            target.focus();
            const box = target.lastElementChild?.tagName === 'P' ? target.lastElementChild : target;
            box.appendChild(node);
            box.appendChild(document.createTextNode('\u00A0'));
        }
    }

    _closeLinkDialog() {
        if (this.linkDialog) this.linkDialog.classList.add('hidden');
        this._linkSavedRange = null;
        this._linkSelectedMap = null;
        this._linkSelectedNote = null;
        this._linkSelectedMarker = null;
        this._linkDialogTab = 'url';
        if (this.linkDialogUrl)  this.linkDialogUrl.value  = '';
        if (this.linkDialogText) this.linkDialogText.value = '';
        if (this.linkMapFilter)  this.linkMapFilter.value  = '';
        if (this.linkNoteFilter) this.linkNoteFilter.value = '';
    }

    /* ================== Кнопки-ссылки на карту/заметку ================== */

    _buildAppUrl(type, id) {
        const params = new URLSearchParams();
        params.set(type === 'map' ? 'mapId' : 'noteId', id);
        if (this.shareToken) params.set('share', this.shareToken);
        // URL — глобальная переменная из config.js
        return `./${type}.html?${params.toString()}`;
    }

    _openAppLink(btn) {
        const type = btn.dataset.appType;
        const id   = Number(btn.dataset.appId);
        if (!type || !id) return;
        if (type === 'marker') {
            const current = this.getMapId();
            const mapId = Number(btn.dataset.mapId) || current;
            if (!mapId) return;
            if (mapId === current) this.onOpenMarker(id);
            else window.open(`${this._buildAppUrl('map', mapId)}&markerId=${id}`, '_blank', 'noopener');
            return;
        }
        if (type !== 'map' && type !== 'note') return;
        const href = this._buildAppUrl(type, id);
        window.open(href, '_blank', 'noopener');
    }

    /* =============== Диалог загрузки изображения =============== */

    _openImageDialog() {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            this._imageSavedRange = sel.getRangeAt(0).cloneRange();
        } else {
            this._imageSavedRange = null;
        }

        this._imageDialogMode = 'url';
        this._imageUploadFile = null;
        this._imageUploadBusy = false;

        this.imageDialogUrl.value = '';
        this.imageDialogFile.value = '';
        this.imageDialogPreviewWrap.classList.add('hidden');
        this.imageDialogPreview.src = '';
        this.imageDialogInfo.textContent = '';
        this.imageDialogError.classList.add('hidden');
        this.imageDialogError.textContent = '';
        this.imageDialogCancel.disabled = false;

        this._switchImageTab('url');
        this._updateImageOkState();

        this.imageDialog.classList.remove('hidden');
        this._hideFormatToolbar();
        setTimeout(() => this.imageDialogUrl.focus(), 50);
    }

    _switchImageTab(tab) {
        this._imageDialogMode = tab;

        this.imageDialogTabs.forEach(t => {
            t.classList.toggle('active', t.dataset.tab === tab);
        });
        this.imageDialogPanes.forEach(p => {
            p.classList.toggle('hidden', p.dataset.pane !== tab);
        });

        this._updateImageOkState();

        if (tab === 'url') {
            setTimeout(() => this.imageDialogUrl.focus(), 30);
        }
    }

    _updateImageOkState() {
        if (this._imageUploadBusy) return;

        let enabled = false;
        if (this._imageDialogMode === 'url') {
            enabled = this.imageDialogUrl.value.trim().length > 0;
        } else {
            enabled = !!this._imageUploadFile;
        }
        this.imageDialogOk.disabled = !enabled;
        this.imageDialogOk.textContent = t('chat.image_dialog_ok');
    }

    async _handleImageFileSelected(file) {
        this._imageUploadFile = null;
        this.imageDialogPreviewWrap.classList.add('hidden');
        this.imageDialogInfo.textContent = '';
        this._hideImageError();
        this._updateImageOkState();

        if (!file) return;

        const check = validateImageFile(file);
        if (!check.ok) {
            this._showImageError(check.message);
            this.imageDialogFile.value = '';
            return;
        }

        this.imageDialogOk.disabled = true;
        this.imageDialogInfo.textContent = t('chat.image_processing');
        this.imageDialogPreviewWrap.classList.remove('hidden');

        try {
            const compressed = await compressImage(file);
            this._imageUploadFile = compressed;

            const reader = new FileReader();
            reader.onload = (e) => {
                this.imageDialogPreview.src = e.target.result;
                if (compressed !== file) {
                    const reduction = ((file.size - compressed.size) / file.size * 100).toFixed(1);
                    const orig = (file.size / (1024 * 1024)).toFixed(2);
                    const comp = (compressed.size / (1024 * 1024)).toFixed(2);
                    this.imageDialogInfo.textContent = t('chat.image_compressed', {
                        from: orig,
                        to: comp,
                        percent: reduction
                    });
                } else {
                    this.imageDialogInfo.textContent = t('chat.image_size', {
                        size: (compressed.size / (1024 * 1024)).toFixed(2)
                    });
                }
                this._updateImageOkState();
            };
            reader.readAsDataURL(compressed);
        } catch (err) {
            console.error(err);
            this._showImageError(t('chat.image_process_failed'));
            this.imageDialogFile.value = '';
            this._imageUploadFile = null;
            this.imageDialogPreviewWrap.classList.add('hidden');
            this._updateImageOkState();
        }
    }

    _showImageError(msg) {
        this.imageDialogError.textContent = msg;
        this.imageDialogError.classList.remove('hidden');
    }

    _hideImageError() {
        this.imageDialogError.classList.add('hidden');
        this.imageDialogError.textContent = '';
    }

    async _confirmImageDialog() {
        if (this._imageUploadBusy) return;
        this._hideImageError();

        if (this._imageDialogMode === 'url') {
            const url = this.imageDialogUrl.value.trim();
            if (!url) return;
            this._insertImageAtSavedRange(url);
            this._closeImageDialog();
            return;
        }

        if (!this._imageUploadFile) return;

        this._imageUploadBusy = true;
        this.imageDialogOk.disabled = true;
        this.imageDialogCancel.disabled = true;
        this.imageDialogOk.textContent = t('chat.image_dialog_uploading');

        try {
            const formData = new FormData();
            formData.append('file', this._imageUploadFile);

            const response = await fileUploadRequest('/messages/images', {
                method: 'POST',
                body: formData
            });

            if (!response.ok) {
                let msg = t('chat.image_upload_failed');
                try {
                    const text = await response.text();
                    if (text) msg = text;
                } catch (_) { /* ignore */ }
                throw new Error(msg);
            }

            const raw = await response.text();
            const imageUrl = (raw || '').trim();
            if (!imageUrl) throw new Error(t('chat.image_server_no_url'));

            const finalUrl = URL + imageUrl;
            if (!/^https?:\/\//i.test(finalUrl)) {
                throw new Error(t('chat.image_server_bad_url', { url: imageUrl }));
            }

            this._insertImageAtSavedRange(finalUrl);
            this._imageUploadBusy = false;
            this._closeImageDialog();
        } catch (err) {
            console.error(err);
            this._showImageError(t('chat.image_upload_failed_details', {
                message: err.message || t('chat.image_unknown_error')
            }));
        } finally {
            this._imageUploadBusy = false;
            this.imageDialogCancel.disabled = false;
            this.imageDialogOk.textContent = t('chat.image_dialog_ok');
            this._updateImageOkState();
        }
    }

    _closeImageDialog(force = false) {
        if (this._imageUploadBusy && !force) return;
        this._imageUploadBusy = false;
        if (this.imageDialog) this.imageDialog.classList.add('hidden');
        this._imageUploadFile = null;
        this._imageSavedRange = null;
        this._hideImageError();
    }

    _insertImageAtSavedRange(src) {
        const img = document.createElement('img');
        img.src = src;
        img.alt = '🖼';
        img.loading = 'lazy';

        let inserted = false;
        const range = this._imageSavedRange;

        if (range) {
            try {
                if (range.startContainer.isConnected) {
                    const insertRange = range.cloneRange();
                    insertRange.collapse(false);
                    insertRange.insertNode(img);

                    const after = document.createTextNode('\u200B');
                    if (img.parentNode) {
                        img.parentNode.insertBefore(after, img.nextSibling);
                        const sel = window.getSelection();
                        const newRange = document.createRange();
                        newRange.setStartAfter(after);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                    inserted = true;
                }
            } catch (e) {
                console.warn('Failed to insert at saved range:', e);
            }
        }

        if (!inserted) {
            const target = (this._lastFormatTarget &&
                this._lastFormatTarget.isConnected &&
                (this._lastFormatTarget === this.chatInput ||
                 this._lastFormatTarget.contentEditable === 'true'))
                ? this._lastFormatTarget
                : this.chatInput;

            if (target) {
                target.focus();
                target.appendChild(img);
                target.appendChild(document.createTextNode('\u200B'));
            }
        }
    }

    /* =================== sanitize / linkify =================== */

    _cleanWordHtml(html) {
    return html
        .replace(/<head[\s\S]*?<\/head>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<xml[\s\S]*?<\/xml>/gi, '')
        .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')  // mso conditional
        .replace(/<meta[^>]*>/gi, '')
        .replace(/<link[^>]*>/gi, '')
        .replace(/<title[\s\S]*?<\/title>/gi, '')
        .replace(/<\/?(html|head|body)\b[^>]*>/gi, '');    // развёрнутые обёртки
}

    sanitizeHtml(html) {
        const doc = new DOMParser().parseFromString(
            '<div>' + this._cleanWordHtml(html) + '</div>', 'text/html');
        const root = doc.createElement('div');
        root.append(...this._toBlocks(this._cleanNodes(doc.body, doc, false), doc));
        return root.innerHTML;
    }

    /** Переносит только разрешённые узлы. pre = true: переводы строк значимы. */
    _cleanNodes(parent, doc, pre) {
        const out = [];
        const el = (tag, children = []) => {
            const node = doc.createElement(tag);
            node.append(...children);
            return node;
        };
        const skip = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'META', 'LINK', 'TITLE', 'SVG', 'IFRAME', 'OBJECT']);

        for (const child of parent.childNodes) {
            if (child.nodeType === 3) {
                let text = child.textContent
                    .replace(/[\u200B\uFEFF\u00AD]/g, '')
                    .replace(/\r\n?/g, '\n');
                if (!pre) text = text.replace(/[ \t\f]*\n[ \t\n\f]*/g, ' ');
                text = text.replace(/[\u00A0\u202F\u2000-\u200A\u3000]/g, ' ');
                if (!pre) { if (text) out.push(doc.createTextNode(text)); continue; }
                text.split('\n').forEach((line, i) => {
                    if (i) out.push(el('br'));
                    if (line) out.push(doc.createTextNode(line));
                });
                continue;
            }
            if (child.nodeType !== 1) continue;

            const tag = child.tagName.toUpperCase();
            if (skip.has(tag) || /^(O|W|M):/.test(tag)) continue;

            const style = child.getAttribute('style') || '';
            const isPre = pre || tag === 'PRE' || /white-space\s*:\s*(pre|break-spaces)/i.test(style);
            const inner = () => this._cleanNodes(child, doc, isPre);

            if (tag === 'BR') { out.push(el('br')); continue; }

            if (tag === 'DETAILS' || child.classList.contains('fold-block')) {
                const head = [...child.children].find(c => c.tagName === 'SUMMARY' || c.classList.contains('fold-title'));
                const rest = child.cloneNode(true);
                if (head) rest.children[[...child.children].indexOf(head)].remove();
                let title = head ? this._cleanNodes(head, doc, isPre) : [];
                // заголовок — одна строка
                title = title.flatMap(n => this._isBlock(n) ? [...n.childNodes] : [n]).filter(n => n.nodeName !== 'BR');
                this._trimInline(title);
                const body = this._toBlocks(this._cleanNodes(rest, doc, isPre), doc);
                if (!title.length && !body.length) continue;
                if (!title.length) title = [doc.createTextNode(t('chat.fold_default_title'))];
                out.push(el('details', [el('summary', title), ...body]));
                continue;
            }

            if (tag === 'BUTTON') {
                const type = child.getAttribute('data-app-type') || '';
                const id   = child.getAttribute('data-app-id') || '';
                const text = (child.textContent || '').replace(/\s+/g, ' ').trim();
                // посторонние кнопки (например «Копировать» из чатов) выбрасываем
                if (!['map', 'note', 'marker'].includes(type) || !/^\d+$/.test(id)) continue;
                const btn = el('button', [text]);
                btn.setAttribute('type', 'button');
                btn.setAttribute('class', 'app-link-btn');
                btn.setAttribute('data-app-type', type);
                btn.setAttribute('data-app-id', id);
                const mapId = child.getAttribute('data-map-id') || '';
                if (type === 'marker' && /^\d+$/.test(mapId)) btn.setAttribute('data-map-id', mapId);
                btn.setAttribute('contenteditable', 'false');
                out.push(btn);
                continue;
            }
            if (tag === 'A') {
                const href = child.getAttribute('href') || '';
                if (!/^https?:\/\//i.test(href)) { out.push(...inner()); continue; }
                const a = el('a', inner());
                a.setAttribute('href', href);
                a.setAttribute('target', '_blank');
                a.setAttribute('rel', 'noopener noreferrer');
                out.push(a);
                continue;
            }
            if (tag === 'IMG') {
                const src = child.getAttribute('src') || '';
                if (!/^https?:\/\//i.test(src)) continue;
                const img = el('img');
                img.setAttribute('src', src);
                img.setAttribute('alt', child.getAttribute('alt') || '🖼');
                out.push(img);
                continue;
            }
            if (tag === 'UL' || tag === 'OL') {
                const items = [];
                for (const node of inner()) {
                    if (node.nodeName === 'LI') items.push(node);
                    else if (/^(UL|OL)$/.test(node.nodeName) && items.length) items.at(-1).append(node);
                    else if (node.textContent.trim()) items.push(el('li', [node]));
                }
                if (items.length) out.push(el(tag.toLowerCase(), items));
                continue;
            }
            if (tag === 'LI') {
                // внутри пункта абзацы превращаем в переносы строк
                const content = [];
                for (const node of inner()) {
                    if (/^(P|BLOCKQUOTE)$/.test(node.nodeName)) {
                        if (content.length) content.push(el('br'));
                        content.push(...node.childNodes);
                    } else content.push(node);
                }
                this._trimInline(content);
                if (content.length) out.push(el('li', content));
                continue;
            }
            if (tag === 'BLOCKQUOTE') {
                const blocks = this._toBlocks(inner(), doc);
                if (blocks.length) out.push(el('blockquote', blocks));
                continue;
            }
            if (/^H[1-6]$/.test(tag)) { out.push(el('p', [el('b', inner())])); continue; }
            if (/^(P|DIV|PRE|TR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|FIGURE|DL|DT|DD)$/.test(tag)) {
                const nodes = inner();
                const hasBlocks = nodes.some(n => this._isBlock(n));
                if (hasBlocks) out.push(...this._toBlocks(nodes, doc));
                else if (nodes.length) out.push(el('p', nodes));
                continue;
            }
            if (/^(TD|TH)$/.test(tag)) { out.push(...inner(), doc.createTextNode(' ')); continue; }

            // инлайн: <b style="font-weight:normal"> из Google Docs жирным не считаем
            let nodes = inner();
            if (nodes.some(n => this._isBlock(n))) { out.push(...nodes); continue; }
            const wrap = (name) => { if (nodes.length) nodes = [el(name, nodes)]; };
            const notBold = /font-weight\s*:\s*(normal|[1-4]00)/i.test(style);
            if (/^(B|STRONG)$/.test(tag) && !notBold) wrap(tag.toLowerCase());
            else if (/^(I|EM|U)$/.test(tag)) wrap(tag.toLowerCase());
            else {
                if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) wrap('b');
                if (/font-style\s*:\s*italic/i.test(style)) wrap('i');
                if (/text-decoration[^;]*underline/i.test(style)) wrap('u');
            }
            out.push(...nodes);
        }
        return out;
    }

    _isBlock(node) {
        return /^(P|BLOCKQUOTE|UL|OL|LI|DETAILS)$/.test(node.nodeName);
    }

    /** Оборачивает «голый» инлайн в <p>, убирает пустые абзацы. */
    _toBlocks(nodes, doc) {
        const blocks = [];
        let inline = [];
        let list = null;
        const flush = () => {
            this._trimInline(inline);
            if (inline.length) {
                const p = doc.createElement('p');
                p.append(...inline);
                blocks.push(p);
            }
            inline = [];
        };
        for (const node of nodes) {
            if (node.nodeName === 'LI') {
                flush();
                if (!list) { list = doc.createElement('ul'); blocks.push(list); }
                list.append(node);
                continue;
            }
            // пробелы между тегами (в т.ч. от Jsoup) не разрывают список
            if (node.nodeType === 3 && !node.textContent.trim() && !inline.length) continue;
            list = null;
            if (node.nodeName === 'P') {
                flush();
                const content = [...node.childNodes];
                this._trimInline(content);
                node.replaceChildren(...content);
                if (content.length) blocks.push(node);
            } else if (this._isBlock(node)) {
                flush();
                blocks.push(node);
            } else {
                inline.push(node);
            }
        }
        flush();
        return blocks;
    }

    /** Убирает пробелы и <br> по краям строки/абзаца. */
    _trimInline(nodes) {
        const empty = (n) => n.nodeName === 'BR' || (n.nodeType === 3 && !n.textContent.trim());
        while (nodes.length && empty(nodes[0])) nodes.shift();
        while (nodes.length && empty(nodes.at(-1))) nodes.pop();
    }

    linkify(text) {
        const hasHtml = /<(b|strong|i|em|u|a|br|img|button|p|div|span|ul|ol|li|blockquote|details|h[1-6])\b/i.test(text);
        return this.sanitizeHtml(hasHtml ? text : this._textToHtml(text));
    }

    /** Простой текст -> абзацы. markdown = true: списки, цитаты, заголовки, **жирный**. */
    _textToHtml(text, markdown = false) {
        const inline = (line) => {
            let s = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            if (markdown) s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
            return s.replace(/https?:\/\/[^\s<]+/g, (url) => `<a href="${url.replace(/"/g, '%22')}">${url}</a>`);
        };
        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        let html = '';
        let para = [];
        const lists = [];   // стек открытых списков: {tag, indent}
        const flush = () => {
            if (para.length) html += `<p>${para.join('<br>')}</p>`;
            para = [];
        };
        const closeLists = (indent = -1) => {
            while (lists.length && lists.at(-1).indent > indent) html += `</li></${lists.pop().tag}>`;
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!markdown) {
                if (line.trim()) para.push(inline(line)); else flush();
                continue;
            }
            if (/^\s*```/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); closeLists(); continue; }
            if (!line.trim()) {
                flush();
                // пустая строка между пунктами не разрывает список
                const next = lines.slice(i + 1).find(l => l.trim()) || '';
                if (!/^\s*([-*•+]|\d+[.)])\s+/.test(next)) closeLists();
                continue;
            }
            const item = line.match(/^(\s*)([-*•+]|\d+[.)])\s+(.*)$/);
            if (item) {
                flush();
                const indent = item[1].length;
                const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
                closeLists(indent);
                let top = lists.at(-1);
                if (top && top.indent === indent && top.tag !== tag) {
                    html += `</li></${lists.pop().tag}>`;
                    top = lists.at(-1);
                }
                if (top && top.indent === indent) html += '</li>';
                else { lists.push({ tag, indent }); html += `<${tag}>`; }
                html += `<li>${inline(item[3])}`;
                continue;
            }
            if (lists.length && /^\s/.test(line)) { html += `<br>${inline(line.trim())}`; continue; }
            closeLists();
            if (/^\s*>/.test(line)) {
                flush();
                const quote = [];
                while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
                i--;
                html += `<blockquote>${this._textToHtml(quote.join('\n'), true)}</blockquote>`;
                continue;
            }
            const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
            if (heading) { flush(); html += `<p><b>${inline(heading[1])}</b></p>`; continue; }
            para.push(inline(line));
        }
        flush();
        closeLists();
        return html;
    }

    /* ====================== Редактор ====================== */

    _insertPasted(html, text) {
        // HTML без абзацев/списков (только <span>) часто теряет строки — тогда берём текст
        const structured = /<(p|div|br|ul|ol|li|blockquote|details|h[1-6]|pre|table)\b/i.test(html || '');
        const useHtml = html && (structured || !/\n/.test((text || '').trim()));
        let clean = useHtml
            ? this.sanitizeHtml(html)
            : this.sanitizeHtml(this._textToHtml(text || '', true));
        if (!clean) return;

        const box = document.createElement('div');
        box.innerHTML = clean;
        // старая ссылка на маркер без номера карты понятна только внутри своей карты
        if (!this.getMapId()) {
            box.querySelectorAll('[data-app-type="marker"]:not([data-map-id])').forEach(b => b.replaceWith(b.textContent));
        }
        // один абзац вставляем «в строку», чтобы не разрывать текущий
        const single = box.children.length === 1 && box.firstElementChild.tagName === 'P';
        clean = single ? box.firstElementChild.innerHTML : box.innerHTML;
        // в заголовок сворачиваемого блока вставляем только текст
        const anchor = window.getSelection().anchorNode;
        const inTitle = (anchor?.nodeType === 3 ? anchor.parentElement : anchor)?.closest('.fold-title');
        if (inTitle) document.execCommand('insertText', false, box.textContent.replace(/\s+/g, ' '));
        else document.execCommand('insertHTML', false, this._toEditorHtml(clean));
    }

    async _pasteFromClipboard() {
        let html = '', text = '';
        try {
            if (navigator.clipboard.read) {
                for (const item of await navigator.clipboard.read()) {
                    if (item.types.includes('text/html'))  html = await (await item.getType('text/html')).text();
                    if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
                }
            } else {
                text = await navigator.clipboard.readText();
            }
        } catch (e) {
            console.warn('Clipboard is not available:', e);
            return;
        }
        this._insertPasted(html, text);
    }

    _isInEditor(node) {
        const el = node.nodeType === 3 ? node.parentElement : node;
        return !!el?.closest('[contenteditable="true"]');
    }

    _placeCaretAtEnd(el) {
        const range = document.createRange();
        let box = el;
        while (box.lastElementChild && /^(P|UL|OL|LI|BLOCKQUOTE|DIV)$/.test(box.lastElementChild.tagName)) {
            box = box.lastElementChild;
            if (box.classList.contains('collapsed')) { box = box.firstElementChild; break; }
        }
        range.selectNodeContents(box);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    _handleBeforeInput(e) {
        const sel = window.getSelection();
        if (!sel.rangeCount || !sel.isCollapsed) return;
        const editor = e.target.closest?.('[contenteditable="true"]');
        if (!editor) return;
        const range = sel.getRangeAt(0);

        if (this._handleFoldInput(e, range, editor)) return;

        if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
            const btn = this._adjacentAppLink(range, editor, e.inputType === 'deleteContentBackward');
            if (btn) {
                e.preventDefault();
                btn.remove();
            }
            return;
        }
        // Enter на пустой строке в цитате — выход из цитаты
        if (e.inputType === 'insertParagraph') {
            const start = range.startContainer;
            const el = start.nodeType === 3 ? start.parentElement : start;
            const quote = el.closest('blockquote');
            if (!quote || !editor.contains(quote) || el.closest('li')) return;
            const line = el.closest('p, div');
            if (!line || line === editor || !quote.contains(line)) return;
            if (line.textContent.trim() || line.querySelector('img, button')) return;
            e.preventDefault();
            const p = document.createElement('p');
            p.innerHTML = '<br>';
            quote.after(p);
            line.remove();
            if (!quote.textContent.trim() && !quote.querySelector('img, button')) quote.remove();
            range.setStart(p, 0);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
        }
    }

    /* ---------- сворачиваемые блоки ---------- */

    /** В редакторе блок всегда раскрыт: обычные div вместо details/summary. */
    _toEditorHtml(html) {
        const box = document.createElement('div');
        box.innerHTML = html;
        for (const details of [...box.querySelectorAll('details')]) {
            const summary = details.querySelector(':scope > summary');
            const fold = this._createFold(summary ? [...summary.childNodes] : []);
            summary?.remove();
            if (details.childNodes.length) fold.lastElementChild.replaceWith(...details.childNodes);
            details.replaceWith(fold);
        }
        return box.innerHTML;
    }

    _createFold(titleNodes, bodyNodes = []) {
        const fold = document.createElement('div');
        fold.className = 'fold-block';
        const title = document.createElement('div');
        title.className = 'fold-title';
        title.dataset.placeholder = t('chat.fold_default_title');
        title.append(...titleNodes);
        if (!title.textContent && !title.querySelector('img, button')) title.innerHTML = '<br>';
        fold.append(title);
        if (bodyNodes.length) fold.append(...bodyNodes);
        else fold.insertAdjacentHTML('beforeend', '<p><br></p>');
        return fold;
    }

    _setCaret(node, atEnd = false) {
        const range = document.createRange();
        range.selectNodeContents(node);
        range.collapse(!atEnd);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    /** Enter/Backspace/Delete внутри сворачиваемого блока. true = обработано. */
    _handleFoldInput(e, range, editor) {
        const el = range.startContainer.nodeType === 3 ? range.startContainer.parentElement : range.startContainer;
        // Backspace сразу после свёрнутого блока: сначала раскрываем, а не стираем вслепую
        if (e.inputType === 'deleteContentBackward') {
            const block = el.closest('p, li, .fold-title');
            const prev = block?.previousElementSibling;
            if (prev?.matches('.fold-block.collapsed')) {
                const before = document.createRange();
                before.selectNodeContents(block);
                before.setEnd(range.startContainer, range.startOffset);
                if (!before.toString().replace(/\u200B/g, '')) {
                    e.preventDefault();
                    prev.classList.remove('collapsed');
                    return true;
                }
            }
        }
        const fold = el.closest('.fold-block');
        if (!fold || !editor.contains(fold)) return false;
        const title = fold.querySelector(':scope > .fold-title');
        const isEmpty = (node) => !node.textContent.replace(/\u200B/g, '').trim() && !node.querySelector('img, button');
        const atEdge = (node, start) => {
            const part = document.createRange();
            part.selectNodeContents(node);
            if (start) part.setEnd(range.startContainer, range.startOffset);
            else part.setStart(range.startContainer, range.startOffset);
            const content = part.cloneContents();
            return !content.textContent.replace(/\u200B/g, '') && !content.querySelector('img, button');
        };
        const newLine = (place) => {
            const p = document.createElement('p');
            p.innerHTML = '<br>';
            place(p);
            return p;
        };
        const enter = e.inputType === 'insertParagraph';
        const backward = e.inputType === 'deleteContentBackward';

        if (title && title.contains(el)) {
            if (enter || e.inputType === 'insertLineBreak') {
                e.preventDefault();
                if (atEdge(title, true) && !isEmpty(title)) {
                    newLine(p => fold.before(p));   // строка перед блоком
                } else {
                    fold.classList.remove('collapsed');
                    const next = title.nextElementSibling || newLine(p => fold.append(p));
                    this._setCaret(next);
                }
                return true;
            }
            if (backward && atEdge(title, true)) {
                e.preventDefault();
                if (isEmpty(fold)) {
                    const p = newLine(line => fold.before(line));
                    fold.remove();
                    this._setCaret(p);
                }
                return true;
            }
            if (e.inputType === 'deleteContentForward' && atEdge(title, false)) {
                e.preventDefault();
                return true;
            }
            return false;
        }

        const line = el.closest('p');
        if (!line || line.parentElement !== fold) return false;
        // не даём первой строке слиться с заголовком
        if (backward && line.previousElementSibling === title && atEdge(line, true)) {
            e.preventDefault();
            this._setCaret(title, true);
            return true;
        }
        // Enter на пустой последней строке — выход из блока
        if (enter && line === fold.lastElementChild && isEmpty(line)) {
            e.preventDefault();
            const p = newLine(next => fold.after(next));
            if (line.previousElementSibling !== title) line.remove();
            this._setCaret(p);
            return true;
        }
        return false;
    }

    _toggleFold(editor) {
        const sel = window.getSelection();
        if (!sel.rangeCount || !editor.contains(sel.getRangeAt(0).startContainer)) {
            this._placeCaretAtEnd(editor);
        }
        const range = sel.getRangeAt(0);
        const elementOf = (n) => n.nodeType === 3 ? n.parentElement : n;
        const current = elementOf(range.startContainer).closest('.fold-block');

        // повторное нажатие разбирает блок обратно на абзацы
        if (current && editor.contains(current)) {
            const title = current.querySelector(':scope > .fold-title');
            if (title) {
                const p = document.createElement('p');
                p.append(...title.childNodes);
                title.replaceWith(p);
            }
            current.replaceWith(...current.childNodes);
            this._placeCaretAtEnd(editor);
            return;
        }

        // «голый» текст сначала оборачиваем в абзацы
        const isBlock = (n) => /^(P|DIV|UL|OL|BLOCKQUOTE)$/.test(n.nodeName);
        const { startContainer, startOffset, endContainer, endOffset, collapsed } = range;
        let p = null;
        for (const node of [...editor.childNodes]) {
            if (isBlock(node)) { p = null; continue; }
            if (!p) { p = document.createElement('p'); node.before(p); }
            p.append(node);
            if (node.nodeName === 'BR') p = null;
        }
        const topOf = (node, offset) => {
            if (node === editor) return editor.childNodes[Math.min(offset, editor.childNodes.length - 1)];
            while (node && node.parentNode !== editor) node = node.parentNode;
            return node;
        };
        const first = topOf(startContainer, startOffset) || editor.lastChild;
        const last = topOf(endContainer, endOffset) || first;
        const picked = [];
        for (let n = first; n; n = n.nextSibling) {
            picked.push(n);
            if (n === last) break;
        }

        // курсор в строке — она станет заголовком; выделено несколько — уйдут внутрь
        const asTitle = picked.length === 1 && picked[0].nodeName === 'P';
        let fold;
        if (asTitle) {
            fold = this._createFold([...picked[0].childNodes].filter(n => n.nodeName !== 'BR'));
            picked[0].replaceWith(fold);
        } else {
            fold = this._createFold([]);
            if (picked.length) {
                picked[0].before(fold);
                fold.lastElementChild.replaceWith(...picked);
            } else {
                editor.append(fold);
            }
        }
        this._setCaret(fold.firstElementChild, true);
    }

    /** Кнопка-ссылка вплотную к каретке (пустые/zero-width узлы пропускаются). */
    _adjacentAppLink(range, editor, backward) {
        let node = range.startContainer;
        let offset = range.startOffset;
        let next;
        if (node.nodeType === 3) {
            const rest = backward ? node.textContent.slice(0, offset) : node.textContent.slice(offset);
            if (rest.replace(/\u200B/g, '')) return null;
            next = backward ? node.previousSibling : node.nextSibling;
        } else {
            next = node.childNodes[backward ? offset - 1 : offset];
        }
        while (true) {
            while (!next) {
                if (node === editor || /^(P|LI|BLOCKQUOTE|DIV)$/.test(node.nodeName)) return null;
                next = backward ? node.previousSibling : node.nextSibling;
                node = node.parentNode;
            }
            if (next.nodeType === 3 && !next.textContent.replace(/\u200B/g, '')) {
                next = backward ? next.previousSibling : next.nextSibling;
                if (!next) return null;
                continue;
            }
            if (next.nodeType !== 1) return null;
            if (next.classList.contains('app-link-btn')) return next;
            if (/^(B|STRONG|I|EM|U)$/.test(next.tagName)) {
                node = next;
                next = backward ? next.lastChild : next.firstChild;
                continue;
            }
            return null;
        }
    }

    /** Первый Enter: набранное до него тоже должно стать абзацем. */
    _wrapLooseStart(editor) {
        const loose = [];
        for (const node of editor.childNodes) {
            if (/^(P|DIV|UL|OL|BLOCKQUOTE)$/.test(node.nodeName)) break;
            loose.push(node);
        }
        if (!loose.length || loose.length === editor.childNodes.length) return;
        const p = document.createElement('p');
        editor.insertBefore(p, loose[0]);
        p.append(...loose);
    }

    _toggleQuote(editor) {
        const sel = window.getSelection();
        if (!sel.rangeCount || !editor.contains(sel.getRangeAt(0).startContainer)) {
            this._placeCaretAtEnd(editor);
        }
        let range = sel.getRangeAt(0);
        const elementOf = (n) => n.nodeType === 3 ? n.parentElement : n;

        // курсор в заголовке блока — цитата относится к первой строке внутри него
        const title = elementOf(range.startContainer).closest('.fold-title');
        if (title && title.contains(range.endContainer)) {
            title.parentElement.classList.remove('collapsed');
            if (!title.nextElementSibling) title.insertAdjacentHTML('afterend', '<p><br></p>');
            this._setCaret(title.nextElementSibling);
            range = sel.getRangeAt(0);
        }
        const { startContainer, startOffset, endContainer, endOffset } = range;
        // работаем внутри самого глубокого блока, в котором лежит всё выделение
        let root = elementOf(startContainer).closest('.fold-block');
        while (root && editor.contains(root)) {
            const head = root.firstElementChild;
            if (root.contains(endContainer) && !head.contains(startContainer) && !head.contains(endContainer)) break;
            root = root.parentElement.closest('.fold-block');
        }
        if (!root || !editor.contains(root)) root = editor;
        const quote = elementOf(startContainer).closest('blockquote');

        if (quote && root !== quote && root.contains(quote)) {
            quote.replaceWith(...quote.childNodes);
        } else {
            const nodes = [...root.childNodes];
            const topIndex = (container, offset) => {
                if (container === root) return Math.min(offset, nodes.length - 1);
                let n = container;
                while (n.parentNode !== root) n = n.parentNode;
                return nodes.indexOf(n);
            };
            const isBlock = (n) => /^(P|DIV|UL|OL|BLOCKQUOTE)$/.test(n.nodeName);
            let from = Math.max(topIndex(startContainer, startOffset), 0);
            let to = Math.max(topIndex(endContainer, endOffset), from);
            // «голую» строку берём целиком
            while (from > 0 && nodes[from] && !isBlock(nodes[from]) && !isBlock(nodes[from - 1]) && nodes[from - 1].nodeName !== 'BR') from--;
            while (to < nodes.length - 1 && !isBlock(nodes[to]) && !isBlock(nodes[to + 1]) && nodes[to + 1].nodeName !== 'BR') to++;

            const wrapper = document.createElement('blockquote');
            const picked = nodes.slice(from, to + 1);
            if (picked.length) root.insertBefore(wrapper, picked[0]);
            else root.append(wrapper);
            if (picked.some(isBlock)) wrapper.append(...picked);
            else {
                const p = document.createElement('p');
                p.append(...picked);
                if (!p.textContent && !p.querySelector('img, button')) p.innerHTML = '<br>';
                wrapper.append(p);
            }
        }

        if (startContainer.isConnected && editor.contains(startContainer) && startContainer !== editor) {
            range.setStart(startContainer, startOffset);
            range.setEnd(endContainer, endOffset);
            sel.removeAllRanges();
            sel.addRange(range);
        } else {
            this._placeCaretAtEnd(editor);
        }
    }

    /* ====================== Размер ====================== */

    _toggleSize() {
        this.root.classList.toggle('expanded');
        if (this.expandBtn) {
            const expanded = this.root.classList.contains('expanded');
            this.expandBtn.dataset.icon = expanded ? 'collapse' : 'expand';
            this.expandBtn.title = expanded
                ? t('chat.collapse_title')
                : t('chat.expand_title');
        }
    }
}