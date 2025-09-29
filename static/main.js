// Make functions available on the global window object so HTML onclick can find them
window.loginUser = loginUser;
window.registerUser = registerUser;
window.toggleAuthForms = toggleAuthForms;
window.sendMessage = sendMessage;
window.backToHome = backToHome;

const socket = io();

// --- Global State Variables ---
let userKeyPair;
let username;
let users = [];
let usersPublicKeys = {};
let currentChat = null;
let unreadCounts = {};

// --- DOM Elements ---
const authScreen = document.getElementById('authScreen');
const chatApp = document.getElementById('chatApp');
const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const sidebar = document.getElementById('sidebar');
const chatArea = document.getElementById('chatArea');
const userListEl = document.getElementById('userList');
const currentUsernameEl = document.getElementById('currentUsername');
const chatScreenEl = document.getElementById('chatScreen');
const placeholderScreen = document.getElementById('placeholderScreen');
const chatWithEl = document.getElementById('chatWith');
const chatEl = document.getElementById('chat');
const messageInput = document.getElementById('message');

// --- IndexedDB ---
const DB_NAME = 'SecureChatDB';
const STORE_NAME = 'user_identities';
let db;

function getDB() {
    return new Promise((resolve, reject) => {
        if (db) {
            return resolve(db);
        }
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = event => {
            const dbInstance = event.target.result;
            if (!dbInstance.objectStoreNames.contains(STORE_NAME)) {
                dbInstance.createObjectStore(STORE_NAME, { keyPath: 'username' });
            }
        };
        request.onsuccess = event => {
            db = event.target.result;
            resolve(db);
        };
        request.onerror = event => {
            reject(event.target.error);
        };
    });
}

async function saveIdentity(username, keyPair) {
    const db = await getDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put({ username, keyPair });
        tx.oncomplete = () => resolve();
        tx.onerror = event => reject(event.target.error);
    });
}

async function loadIdentity(usernameToLoad) {
    const db = await getDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const getRequest = store.get(usernameToLoad);
        getRequest.onsuccess = event => resolve(event.target.result || null);
        getRequest.onerror = event => reject(event.target.error);
    });
}

// --- Authentication Flow ---
function showAuthScreen() {
    authScreen.style.display = 'flex';
    chatApp.style.display = 'none';
}

function showChatApp() {
    authScreen.style.display = 'none';
    chatApp.style.display = 'flex';
    currentUsernameEl.innerText = username;
    // On mobile, ensure the chat area is hidden initially
    if (window.innerWidth <= 768) {
        sidebar.style.display = 'flex';
        chatArea.style.display = 'none';
    }
}

function toggleAuthForms() {
    const isLoginVisible = loginForm.style.display !== 'none';
    loginForm.style.display = isLoginVisible ? 'none' : 'block';
    registerForm.style.display = isLoginVisible ? 'block' : 'none';
}

async function loginUser() {
    const loginUsername = document.getElementById('loginUsername').value.trim();
    if (!loginUsername) return alert("Please enter your username.");

    const identity = await loadIdentity(loginUsername);
    if (!identity) return alert("Account not found on this device. Please register first.");

    username = identity.username;
    userKeyPair = identity.keyPair;
    socket.emit('login', { username });
    showChatApp();
}

async function registerUser() {
    const newUsername = document.getElementById('registerUsername').value.trim();
    if (!newUsername) return alert("Please choose a username.");

    userKeyPair = await window.crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]
    );
    
    const pubKey = await window.crypto.subtle.exportKey("raw", userKeyPair.publicKey);
    const pubKeyBase64 = btoa(String.fromCharCode(...new Uint8Array(pubKey)));
    
    socket.once('registration_success', async () => {
        console.log('Registration successful. Saving identity locally.');
        await saveIdentity(newUsername, userKeyPair);
        username = newUsername;
        showChatApp();
    });

    socket.once('registration_failed', (data) => alert(data.message));

    socket.emit('register', { username: newUsername, public_key: pubKeyBase64 });
}

// --- Main App Initialization ---
showAuthScreen();

// --- Socket.IO Handlers ---
socket.on('user_list', list => {
    users = list.filter(u => u !== username);
    updateUserListUI();
});

socket.on('users_public_keys', data => { usersPublicKeys = data; });

socket.on('chat_history', async history => {
    chatEl.innerHTML = '';
    for (const msg of history) {
        const isMyMessage = msg.user === username;
        const decryptionKeyB64 = isMyMessage ? usersPublicKeys[msg.recipient] : msg.sender_public_key;
        const userToShow = isMyMessage ? 'You' : msg.user;

        if (!decryptionKeyB64) {
             addMessageToChat('System', '[Error: Key unavailable]');
             continue;
        }
        try {
            const decrypted = await decryptMessage(msg.message, decryptionKeyB64);
            addMessageToChat(userToShow, decrypted);
        } catch (e) {
            addMessageToChat('System', '[Could not decrypt message]');
        }
    }
});

socket.on('receive_message', async data => {
    if (data.recipient !== username) return;

    const decrypted = await decryptMessage(data.message, data.sender_public_key);
    if (currentChat === data.user) {
        addMessageToChat(data.user, decrypted);
    } else {
        unreadCounts[data.user] = (unreadCounts[data.user] || 0) + 1;
        updateUserListUI();
    }
});

// --- UI & Navigation ---
function updateUserListUI() {
    userListEl.innerHTML = '';
    if (users.length === 0) {
        userListEl.innerHTML = '<li class="no-users">No other operators online.</li>';
        return;
    }
    users.forEach(u => {
        const count = unreadCounts[u] || 0;
        const li = document.createElement('li');
        // --- NEW: HTML structure for user list item with badge ---
        li.innerHTML = `
            <div class="user-info">
                <div class="user-avatar">${u.charAt(0).toUpperCase()}</div>
                <span class="user-name">${u}</span>
            </div>
            ${count > 0 ? `<span class="unread-count">${count}</span>` : ''}
        `;
        li.onclick = () => openChat(u);
        if (currentChat === u) li.classList.add('active');
        userListEl.appendChild(li);
    });
}

function openChat(otherUser) {
    currentChat = otherUser;
    // --- RESPONSIVE LOGIC ---
    if (window.innerWidth <= 768) {
        sidebar.style.display = 'none';
        chatArea.style.display = 'flex';
    }
    chatScreenEl.style.display = 'flex';
    placeholderScreen.style.display = 'none';
    chatWithEl.innerText = otherUser;
    chatEl.innerHTML = '';
    unreadCounts[otherUser] = 0; // Reset count on opening chat
    updateUserListUI(); // Update UI to remove badge
    socket.emit('join_room', { user: username, other_user: otherUser });
}

function backToHome() {
    currentChat = null;
    // --- RESPONSIVE LOGIC ---
    if (window.innerWidth <= 768) {
        sidebar.style.display = 'flex';
        chatArea.style.display = 'none';
    }
    chatScreenEl.style.display = 'none';
    placeholderScreen.style.display = 'flex';
    updateUserListUI();
}

function addMessageToChat(user, message) {
    const wrapper = document.createElement('div');
    wrapper.classList.add('message-wrapper', user === 'You' ? 'sent' : 'received');
    const msgDiv = document.createElement('div');
    msgDiv.classList.add('message');
    if (user !== 'You') {
        const senderName = document.createElement('strong');
        senderName.textContent = user;
        msgDiv.appendChild(senderName);
    }
    const msgText = document.createTextNode(message);
    msgDiv.appendChild(msgText);
    wrapper.appendChild(msgDiv);
    chatEl.appendChild(wrapper);
    chatEl.scrollTop = chatEl.scrollHeight;
}

// --- Crypto & Message Sending ---
async function encryptMessage(message, recipientPublicKey) {
    const sharedSecret = await window.crypto.subtle.deriveKey({ name: "ECDH", public: recipientPublicKey }, userKeyPair.privateKey, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const encodedMsg = new TextEncoder().encode(message);
    const ciphertext = await window.crypto.subtle.encrypt({ name: "AES-GCM", iv }, sharedSecret, encodedMsg);
    return JSON.stringify({
        iv: Array.from(iv),
        data: btoa(String.fromCharCode(...new Uint8Array(ciphertext)))
    });
}

async function decryptMessage(encryptedMsgStr, otherUserPublicKeyB64) {
    const encryptedMsg = JSON.parse(encryptedMsgStr);
    const pubKeyBuffer = base64ToArrayBuffer(otherUserPublicKeyB64);
    const otherUserKey = await window.crypto.subtle.importKey("raw", pubKeyBuffer, { name: "ECDH", namedCurve: "P-256" }, true, []);
    const sharedSecret = await window.crypto.subtle.deriveKey({ name: "ECDH", public: otherUserKey }, userKeyPair.privateKey, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = new Uint8Array(encryptedMsg.iv);
    const data = base64ToArrayBuffer(encryptedMsg.data);
    const decrypted = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, sharedSecret, data);
    return new TextDecoder().decode(decrypted);
}

function base64ToArrayBuffer(base64) {
    const binaryString = window.atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
}

async function sendMessage() {
    const message = messageInput.value.trim();
    if (!message || !currentChat) return;

    addMessageToChat('You', message);
    messageInput.value = '';

    const recipientPublicKeyBase64 = usersPublicKeys[currentChat];
    const pubKeyBuffer = base64ToArrayBuffer(recipientPublicKeyBase64);
    const recipientKey = await window.crypto.subtle.importKey("raw", pubKeyBuffer, { name: "ECDH", namedCurve: "P-256" }, true, []);
    
    const encrypted = await encryptMessage(message, recipientKey);
    const myPublicKey = await window.crypto.subtle.exportKey("raw", userKeyPair.publicKey);
    const myPublicKeyB64 = btoa(String.fromCharCode(...new Uint8Array(myPublicKey)));

    socket.emit('send_message', {
        user: username,
        recipient: currentChat,
        message: encrypted,
        sender_public_key: myPublicKeyB64
    });
}

messageInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') sendMessage();
});

