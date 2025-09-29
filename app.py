import sqlite3
from flask import Flask, render_template,request
from flask_socketio import SocketIO, emit, join_room

# --- Flask App and SocketIO Initialization ---
app = Flask(__name__)
app.config['SECRET_KEY'] = 'your-super-secret-key-that-is-long-and-random'
socketio = SocketIO(app, cors_allowed_origins="*")

# --- Database Setup and Helpers ---
DB_NAME = 'chat.db'

def init_db():
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS users (
            username TEXT PRIMARY KEY,
            public_key TEXT NOT NULL
        )
    ''')
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            room TEXT NOT NULL,
            sender TEXT NOT NULL,
            recipient TEXT NOT NULL,
            ciphertext TEXT NOT NULL,
            sender_public_key TEXT NOT NULL
        )
    ''')
    conn.commit()
    conn.close()
    print("Database initialized successfully.")

# ... (user functions remain the same)
def user_exists(username):
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("SELECT 1 FROM users WHERE username = ?", (username,))
    exists = cursor.fetchone() is not None
    conn.close()
    return exists

def add_user(username, public_key):
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("INSERT INTO users (username, public_key) VALUES (?, ?)", (username, public_key))
    conn.commit()
    conn.close()

def get_all_users():
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("SELECT username, public_key FROM users")
    users_dict = {row[0]: row[1] for row in cursor.fetchall()}
    conn.close()
    return users_dict


# --- Message Database Functions ---
def save_message(room, sender, recipient, ciphertext, sender_public_key):
    # --- THIS IS THE CRITICAL DEBUGGING STEP ---
    print(f"[DEBUG] Attempting to save message from {sender} to {recipient} in room {room}")
    try:
        conn = sqlite3.connect(DB_NAME)
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO messages (room, sender, recipient, ciphertext, sender_public_key) VALUES (?, ?, ?, ?, ?)",
            (room, sender, recipient, ciphertext, sender_public_key)
        )
        conn.commit()
        conn.close()
        print(f"[DEBUG] Message successfully saved to database.")
    except Exception as e:
        print(f"[ERROR] FAILED TO SAVE MESSAGE: {e}")


def get_message_history(room):
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "SELECT sender, recipient, ciphertext, sender_public_key FROM messages WHERE room = ? ORDER BY id ASC",
        (room,)
    )
    history = [
        {'user': row[0], 'recipient': row[1], 'message': row[2], 'sender_public_key': row[3]}
        for row in cursor.fetchall()
    ]
    conn.close()
    return history

# --- Flask Routes & SocketIO Events ---
# ... (the rest of the file is the same)
@app.route('/')
def index():
    return render_template('index.html')

@socketio.on('connect')
def handle_connect():
    all_users = get_all_users()
    emit('user_list', list(all_users.keys()))
    emit('users_public_keys', all_users)

@socketio.on('register')
def register_user(data):
    username = data['username']
    if user_exists(username):
        emit('registration_failed', {'message': f'Username "{username}" is already taken.'})
        return
    add_user(username, data['public_key'])
    emit('registration_success')
    all_users = get_all_users()
    emit('user_list', list(all_users.keys()), broadcast=True)
    emit('users_public_keys', all_users, broadcast=True)

@socketio.on('login')
def handle_login(data):
    username = data['username']
    all_users = get_all_users()
    emit('user_list', list(all_users.keys()), broadcast=True)
    emit('users_public_keys', all_users, broadcast=True)

@socketio.on('join_room')
def join_chat_room(data):
    room = get_room_name(data['user'], data['other_user'])
    join_room(room)
    history = get_message_history(room)
    emit('chat_history', history)

@socketio.on('send_message')
def handle_message(data):
    sender = data['user']
    recipient = data['recipient']
    room = get_room_name(sender, recipient)
    save_message(room, sender, recipient, data['message'], data['sender_public_key'])
    payload = {
        'user': sender,
        'message': data['message'],
        'recipient': recipient,
        'sender_public_key': data.get('sender_public_key')
    }
    emit('receive_message', payload, room=room)

def get_room_name(user1, user2):
    return '-'.join(sorted([user1, user2]))

if __name__ == '__main__':
    init_db()
    socketio.run(app, host='0.0.0.0', port=5000, debug=True)
