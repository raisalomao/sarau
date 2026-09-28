const showFormBtn = document.getElementById('showFormBtn');
const loginModal = document.getElementById('loginModal');

function openLoginModal() {
  loginModal.hidden = false;
  requestAnimationFrame(() => document.getElementById('id_username').focus());
}

function closeLoginModal() {
  loginModal.hidden = true;
}

showFormBtn.addEventListener('click', openLoginModal);

loginModal.addEventListener('click', (e) => {
  if (e.target === loginModal) closeLoginModal();
});
loginModal.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', closeLoginModal);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !loginModal.hidden) closeLoginModal();
});

// Google/Apple: se o provedor tiver credenciais reais configuradas no
// .env (GOOGLE_CLIENT_ID/APPLE_CLIENT_ID), manda pro fluxo OAuth de
// verdade via allauth. Sem isso, avisa em vez de fingir que funciona
// — não tem como logar de verdade sem um app OAuth criado no console
// do provedor (Google Cloud Console / Apple Developer).
function wireSocialButton(id, providerLabel) {
  const btn = document.getElementById(id);
  if (!btn || btn.disabled) return;
  btn.addEventListener('click', () => {
    if (btn.dataset.configured === 'true') {
      window.location.href = btn.dataset.href;
    } else {
      alert(`Login com ${providerLabel} ainda não tem credenciais configuradas neste projeto (falta client ID/secret no .env). Use usuário e senha por enquanto.`);
    }
  });
}
wireSocialButton('googleBtn', 'Google');
wireSocialButton('appleBtn', 'Apple');

// --- dentro do modal ---
const loginForm = document.getElementById('loginForm');
const loginCard = loginModal.querySelector('.login-modal');
const loginError = loginForm.querySelector('.modal-error');
const usernameInput = document.getElementById('id_username');
const passwordInput = document.getElementById('id_password');
const submitBtn = document.getElementById('loginSubmitBtn');
const togglePasswordBtn = document.getElementById('togglePasswordBtn');

function shakeCard() {
  loginCard.classList.remove('is-shaking');
  void loginCard.offsetWidth; // reinicia a animação se já estava tremendo
  loginCard.classList.add('is-shaking');
}

function showLoginError(msg, field) {
  loginError.textContent = msg;
  if (field) {
    field.closest('.login-field').classList.add('is-invalid');
    field.focus();
  }
  shakeCard();
}

togglePasswordBtn.addEventListener('click', () => {
  const show = passwordInput.type === 'password';
  passwordInput.type = show ? 'text' : 'password';
  togglePasswordBtn.setAttribute('aria-pressed', String(show));
  togglePasswordBtn.setAttribute('aria-label', show ? 'Esconder senha' : 'Mostrar senha');
  passwordInput.focus();
});

[usernameInput, passwordInput].forEach((input) => {
  input.addEventListener('input', () => {
    input.closest('.login-field').classList.remove('is-invalid');
    loginError.textContent = '';
  });
});

// `novalidate` no form: o balão nativo do navegador destoa do resto da
// tela, então a checagem de campo vazio é feita aqui, no mesmo lugar do
// erro de senha errada.
loginForm.addEventListener('submit', (e) => {
  if (!usernameInput.value.trim()) {
    e.preventDefault();
    showLoginError('Digite seu usuário.', usernameInput);
    return;
  }
  if (!passwordInput.value) {
    e.preventDefault();
    showLoginError('Digite sua senha.', passwordInput);
    return;
  }
  submitBtn.classList.add('is-loading');
  submitBtn.disabled = true;
});

// voltou da navegação (botão "voltar"): o form sai do estado de carregando
window.addEventListener('pageshow', () => {
  submitBtn.classList.remove('is-loading');
  submitBtn.disabled = false;
});

if (window.SARAU_LOGIN_CTX && window.SARAU_LOGIN_CTX.hasErrors) {
  openLoginModal();
  loginCard.querySelectorAll('.login-field').forEach((f) => f.classList.add('is-invalid'));
  shakeCard();
}

// --- criar conta -----------------------------------------------------
// Cadastro local (usuário e senha), no mesmo desenho do modal de entrar.
// A validação de verdade (usuário repetido, senha fraca) é do servidor;
// aqui só os campos vazios e a confirmação, pra responder sem ida e volta.
const signupBtn = document.getElementById('signupBtn');
const signupModal = document.getElementById('signupModal');
const signupForm = document.getElementById('signupForm');
const signupCard = signupModal.querySelector('.login-modal');
const signupError = signupForm.querySelector('.modal-error');
const signupUser = document.getElementById('signup_username');
const signupPass1 = document.getElementById('signup_password1');
const signupPass2 = document.getElementById('signup_password2');
const signupSubmitBtn = document.getElementById('signupSubmitBtn');

function openSignupModal() {
  closeLoginModal();
  signupModal.hidden = false;
  requestAnimationFrame(() => signupUser.focus());
}

function closeSignupModal() {
  signupModal.hidden = true;
}

function showSignupError(msg, field) {
  signupError.textContent = msg;
  if (field) {
    field.closest('.login-field').classList.add('is-invalid');
    field.focus();
  }
  signupCard.classList.remove('is-shaking');
  void signupCard.offsetWidth;
  signupCard.classList.add('is-shaking');
}

signupBtn.addEventListener('click', openSignupModal);
signupModal.addEventListener('click', (e) => {
  if (e.target === signupModal) closeSignupModal();
});
signupModal.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', closeSignupModal);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !signupModal.hidden) closeSignupModal();
});

[signupUser, signupPass1, signupPass2].forEach((input) => {
  input.addEventListener('input', () => {
    input.closest('.login-field').classList.remove('is-invalid');
    signupError.textContent = '';
  });
});

signupForm.addEventListener('submit', (e) => {
  if (!signupUser.value.trim()) {
    e.preventDefault();
    showSignupError('Escolha um usuário.', signupUser);
    return;
  }
  if (!signupPass1.value) {
    e.preventDefault();
    showSignupError('Escolha uma senha.', signupPass1);
    return;
  }
  if (signupPass1.value !== signupPass2.value) {
    e.preventDefault();
    showSignupError('As senhas não conferem.', signupPass2);
    return;
  }
  signupSubmitBtn.classList.add('is-loading');
  signupSubmitBtn.disabled = true;
});

window.addEventListener('pageshow', () => {
  signupSubmitBtn.classList.remove('is-loading');
  signupSubmitBtn.disabled = false;
});

// o servidor recusou o cadastro: reabre o modal com a mensagem dele
if (window.SARAU_LOGIN_CTX && window.SARAU_LOGIN_CTX.signupError) {
  openSignupModal();
  signupCard.classList.add('is-shaking');
}
