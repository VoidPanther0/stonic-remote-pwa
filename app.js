// PWA App Logic - phone remote control over a Supabase Realtime relay
class StonicRemoteApp {
    constructor() {
        this.isConnected = false;

        // Element references
        this.messageInput = document.getElementById('message-input');
        this.modelSelect = document.getElementById('model-select');
        this.tokenInput = document.getElementById('token-input');
        this.thinkingIndicator = document.getElementById('ai-thinking');
        this.activeModelName = document.getElementById('active-model-name');
        this.messagesContainer = document.getElementById('messages');
        this.micBtn = document.getElementById('mic-btn');

        this.init();
    }

    init() {
        this.loadSavedToken();
        this.setupEventListeners();
        this.checkURLParams();
    }

    loadSavedToken() {
        const saved = localStorage.getItem('stonic_token');
        if (saved) {
            try {
                const data = JSON.parse(saved);
                if (this.tokenInput && data.token) this.tokenInput.value = data.token;
            } catch (e) {
                console.error('Failed to load saved token:', e);
            }
        }
    }

    checkURLParams() {
        const params = new URLSearchParams(window.location.search);
        const urlToken = params.get('token');
        if (urlToken && this.tokenInput) {
            this.tokenInput.value = urlToken;
        }
    }

    setupEventListeners() {
        const connectBtn = document.getElementById('connect-btn');
        if (connectBtn) connectBtn.addEventListener('click', () => this.connect());

        if (this.tokenInput) {
            this.tokenInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') this.connect();
            });
        }

        const disconnectBtn = document.getElementById('disconnect-btn');
        if (disconnectBtn) disconnectBtn.addEventListener('click', () => this.disconnect());

        const sendBtn = document.getElementById('send-btn');
        if (sendBtn) sendBtn.addEventListener('click', () => this.sendMessage());

        if (this.messageInput) {
            this.messageInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    this.sendMessage();
                }
            });

            this.messageInput.addEventListener('input', (e) => {
                e.target.style.height = 'auto';
                e.target.style.height = Math.min(e.target.scrollHeight, 150) + 'px';
            });
        }

        if (this.micBtn) {
            this.micBtn.addEventListener('click', () => {
                this.showToast('Voice input is not available in remote mode.');
            });
        }

        if (this.modelSelect) {
            this.modelSelect.addEventListener('change', () => {
                const selectedText = this.modelSelect.options[this.modelSelect.selectedIndex].text;
                if (this.activeModelName) this.activeModelName.textContent = selectedText.split(' ').pop();
            });
        }
    }

    // --- Real remote link: Supabase Realtime broadcast, AES-GCM encrypted with a key
    // derived from the pairing code shown on the PC (same derivation as remote-control.js).
    async connect() {
        const code = this.tokenInput ? this.tokenInput.value.trim().toLowerCase() : '';
        if (!/^[0-9a-f]{32}$/.test(code)) { this.showError('Enter the 32-character code from Stonic on your PC'); return; }
        this.setConnecting(true);
        try {
            const sha = async (t) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)));
            const hex = (u) => Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
            this.topic = 'realtime:rc-' + hex(await sha('ch:' + code)).slice(0, 32);
            this.key = await crypto.subtle.importKey('raw', await sha('key:' + code), 'AES-GCM', false, ['encrypt', 'decrypt']);
            this.ref = 1;
            const ws = this.ws = new WebSocket('wss://iwtlrnphymficpicjohl.supabase.co/realtime/v1/websocket?apikey=sb_publishable_pv-bSSzJIZ2z805mzgDivg_oJb49Bai&vsn=1.0.0');
            ws.onopen = () => {
                ws.send(JSON.stringify({ topic: this.topic, event: 'phx_join', ref: '1', join_ref: '1',
                    payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, private: false } } }));
                this.hb = setInterval(() => ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(++this.ref) })), 25000);
                this.cmd({ t: 'hello', name: navigator.userAgent.slice(0, 60) });
                this.helloTimer = setInterval(() => this.cmd({ t: 'hello', name: navigator.userAgent.slice(0, 60) }), 3000);
            };
            ws.onmessage = async (ev) => {
                try {
                    const f = JSON.parse(ev.data);
                    const d = f.event === 'broadcast' && f.payload && f.payload.payload && f.payload.payload.d;
                    if (d) this.onPc(await this.open(d));
                } catch (e) { /* not ours */ }
            };
            ws.onclose = () => { if (this.isConnected) this.disconnect(); else this.setConnecting(false); };
            this.connectTimeout = setTimeout(() => { if (!this.isConnected) { this.showError('PC did not answer. Check the code and approve on the PC.'); this.disconnect(); } }, 60000);
            localStorage.setItem('stonic_token', JSON.stringify({ token: code, savedAt: Date.now() }));
        } catch (e) { this.setConnecting(false); this.showError('Could not connect'); }
    }

    async seal(obj) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, new TextEncoder().encode(JSON.stringify(obj))));
        const out = new Uint8Array(12 + enc.length); out.set(iv); out.set(enc, 12);
        return btoa(String.fromCharCode(...out));
    }

    async open(b64) {
        const buf = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, this.key, buf.slice(12));
        return JSON.parse(new TextDecoder().decode(dec));
    }

    async cmd(obj) {
        if (!this.ws || this.ws.readyState !== 1) return;
        this.ws.send(JSON.stringify({ topic: this.topic, event: 'broadcast', ref: String(++this.ref),
            payload: { type: 'broadcast', event: 'msg', payload: { d: await this.seal(obj) } } }));
    }

    onPc(m) {
        if (m.t === 'ready' && !this.isConnected) {
            clearInterval(this.helloTimer); clearTimeout(this.connectTimeout);
            this.isConnected = true; this.setConnecting(false);
            this.switchScreen('chat'); this.updateConnectionStatus(true);
            this.buildRemoteView(); this.cmd({ t: 'watch', on: true });
        } else if (m.t === 'denied') {
            this.showError('The PC denied this device'); this.disconnect();
        } else if (m.t === 'frame' && this.screenImg) {
            this.screenImg.src = 'data:image/jpeg;base64,' + m.img;
        }
    }

    buildRemoteView() {
        if (!this.messagesContainer) return;
        this.messagesContainer.innerHTML = '<img id="pc-screen" alt="PC screen" style="width:100%;touch-action:none;border-radius:8px;background:#000">'
            + '<div id="pc-keys" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px"></div>';
        const img = this.screenImg = document.getElementById('pc-screen');
        const pos = (e) => { const r = img.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
        let last = 0, moved = false;
        img.addEventListener('pointerdown', () => { moved = false; });
        img.addEventListener('pointermove', (e) => { if (e.buttons && Date.now() - last > 60) { last = Date.now(); moved = true; this.cmd({ t: 'move', ...pos(e) }); } });
        img.addEventListener('pointerup', (e) => { if (!moved) this.cmd({ t: 'click', ...pos(e) }); });
        img.addEventListener('contextmenu', (e) => { e.preventDefault(); this.cmd({ t: 'click', button: 'right', ...pos(e) }); });
        const keys = [['Enter', 'enter'], ['Esc', 'escape'], ['Tab', 'tab'], ['Back', 'backspace'], ['\u2191', 'up'], ['\u2193', 'down'], ['\u2190', 'left'], ['\u2192', 'right'], ['Scroll \u2191', 'su'], ['Scroll \u2193', 'sd']];
        const box = document.getElementById('pc-keys');
        keys.forEach(([label, k]) => {
            const b = document.createElement('button'); b.textContent = label; b.className = 'nav-action';
            b.onclick = () => this.cmd(k === 'su' ? { t: 'scroll', dy: 5 } : k === 'sd' ? { t: 'scroll', dy: -5 } : { t: 'key', key: k });
            box.appendChild(b);
        });
    }

    disconnect() {
        clearInterval(this.hb); clearInterval(this.helloTimer); clearTimeout(this.connectTimeout);
        if (this.ws) { try { this.cmd({ t: 'bye' }); this.ws.close(); } catch (e) { /* closed */ } this.ws = null; }
        this.isConnected = false; this.screenImg = null;
        this.setConnecting(false);
        this.switchScreen('auth');
        this.clearMessages();
    }

    sendMessage() {
        if (!this.messageInput || !this.isConnected) return;
        const text = this.messageInput.value;
        if (!text) return;
        this.cmd({ t: 'type', text });
        this.messageInput.value = '';
        this.messageInput.style.height = 'auto';
        this.showToast('Typed on PC');
    }

    addMessage(sender, text) {
        if (!this.messagesContainer) return;

        const welcomeMsg = this.messagesContainer.querySelector('.centered-hint');
        if (welcomeMsg) welcomeMsg.remove();

        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${sender}`;

        const content = sender === 'ai'
            ? (window.marked ? window.marked.parse(text) : `<p>${this.escapeHtml(text)}</p>`)
            : `<p>${this.escapeHtml(text)}</p>`;

        messageDiv.innerHTML = `
            <span class="message-label">${sender === 'user' ? 'Identity' : 'Stonic'}</span>
            <div class="message-bubble">${content}</div>
        `;

        this.messagesContainer.appendChild(messageDiv);
        setTimeout(() => this.scrollToBottom(), 50);
    }

    setThinking(status) {
        if (this.thinkingIndicator) {
            this.thinkingIndicator.style.display = status ? 'flex' : 'none';
            if (status) this.scrollToBottom();
        }
    }

    clearMessages() {
        if (!this.messagesContainer) return;
        this.messagesContainer.innerHTML = `
            <div class="centered-hint">
                <div class="hint-icon"><img src="./logo.png" width="32"></div>
                <h3>Terminal Active</h3>
                <p>Secure remote session established.</p>
            </div>
        `;
    }

    scrollToBottom() {
        if (!this.messagesContainer) return;
        this.messagesContainer.scrollTop = this.messagesContainer.scrollHeight;
    }

    switchScreen(screenName) {
        document.querySelectorAll('.screen').forEach(screen => {
            screen.classList.remove('active');
        });
        const target = document.getElementById(`${screenName}-screen`);
        if (target) target.classList.add('active');
    }

    setConnecting(isConnecting) {
        const btn = document.getElementById('connect-btn');
        if (!btn) return;
        const btnText = btn.querySelector('.btn-text');
        const btnLoader = btn.querySelector('.btn-loader');

        btn.disabled = isConnecting;
        if (btnText) btnText.style.display = isConnecting ? 'none' : 'inline';
        if (btnLoader) btnLoader.style.display = isConnecting ? 'block' : 'none';
    }

    updateConnectionStatus(isOnline) {
        const statusText = document.getElementById('connection-status');
        if (statusText) {
            statusText.innerHTML = isOnline ?
                '<span class="pulse-dot"></span> Active' :
                '<span class="pulse-dot" style="background: var(--error)"></span> Offline';
        }
    }

    showError(message) {
        const errorDiv = document.getElementById('auth-error');
        if (errorDiv) {
            errorDiv.textContent = message;
            errorDiv.style.display = 'block';
            setTimeout(() => { errorDiv.style.display = 'none'; }, 5000);
        }
    }

    showToast(message) {
        const existing = document.querySelector('.ui-toast');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.className = 'ui-toast';
        toast.textContent = message;
        Object.assign(toast.style, {
            position: 'fixed',
            bottom: '24px',
            left: '50%',
            transform: 'translateX(-50%)',
            background: 'rgba(20,24,32,0.95)',
            color: '#fff',
            padding: '10px 14px',
            borderRadius: '10px',
            fontSize: '13px',
            zIndex: '9999',
            border: '1px solid rgba(255,255,255,0.08)'
        });
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2500);
    }

    escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }
}

// Initialize
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { window.app = new StonicRemoteApp(); });
} else {
    window.app = new StonicRemoteApp();
}
