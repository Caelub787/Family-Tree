// "Forgot the code?" There's no email reset. Instead it shows who to text,
// which editors fill in under Settings.
import { helpContact } from './app.js';
import { html, openModal, icon } from './ui.js';

// A link that opens a new text message. "?&body=" works on both iPhone and Android.
export function smsHref(phone, body = '') {
  const to = String(phone || '').replace(/[^\d+]/g, '');
  return `sms:${to}${body ? `?&body=${encodeURIComponent(body)}` : ''}`;
}

export const telHref = (phone) => `tel:${String(phone || '').replace(/[^\d+]/g, '')}`;

export function forgotModal({ account = false } = {}) {
  const help = helpContact();
  const who = help?.name || 'us';
  const ask = account ? 'Hi! I forgot my password for the family tree site. Can you help me get back in?'
    : 'Hi! Can you send me the family code for the family tree site?';
  openModal({
    title: account ? 'Forgot your password?' : 'Forgot the code?',
    body: help ? html`
      <div class="help-card">
        <p>No problem. Text <strong>${who}</strong> at <strong>${help.phone}</strong> and ask for the family code.
          ${account ? 'They can also make you a new password for your account.' : 'They can send it right back.'}</p>
        <a class="btn btn-primary btn-big btn-block" href="${smsHref(help.phone, ask)}">${icon('message')} Text ${who}</a>
        <a class="btn btn-block" href="${telHref(help.phone)}" style="margin-top:8px">${icon('phone')} Call instead</a>
      </div>`
      : html`<p>Ask whoever sent you the link to the site. They can send you the family code${account ? ', or make you a new password' : ''}.</p>`,
  });
}
