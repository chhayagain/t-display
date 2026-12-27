// The invite code page. The server checks the code and sets a cookie this script can't read.

const form = document.getElementById('login');
const input = document.getElementById('code');
const status = document.getElementById('login-status');
const button = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = '';
  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: input.value }),
    });
    if (response.ok) return location.reload(); // Same address, now showing the app.
    status.textContent = `${(await response.json()).error}.`;
    input.select();
  } catch {
    status.textContent = 'Can’t reach the app. Check your connection and try again.';
  }
  button.disabled = false;
});
