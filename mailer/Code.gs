/**
 * Business Module - email sender (Google Apps Script web app, free).
 * Runs as YOUR Google account, so emails go from your Gmail automatically,
 * with no "Allow" popup in the app. Payment emails are sent into the same
 * Gmail thread as the bill email (threadId + In-Reply-To/References headers).
 *
 * Setup: Extensions > Apps Script (script.new), paste this file and appsscript.json,
 * set KEY below to any long random text (same text goes in the app's Settings > Email),
 * Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone.
 */
const KEY = 'CHANGE-ME-TO-A-LONG-RANDOM-TEXT';

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (!body.key || body.key !== KEY) return json({ ok: false, error: 'Wrong mailer key' });
    if (body.action === 'ping') return json({ ok: true, email: Session.getEffectiveUser().getEmail() });
    if (body.action !== 'send') return json({ ok: false, error: 'Unknown action' });

    const resource = { raw: body.raw }; // base64url MIME built by the app
    if (body.threadId) resource.threadId = body.threadId;
    const sent = Gmail.Users.Messages.send(resource, 'me');
    // Read back the real Message-ID so later replies point at it.
    let messageId = '';
    try {
      const meta = Gmail.Users.Messages.get('me', sent.id, { format: 'metadata', metadataHeaders: ['Message-ID'] });
      const h = (meta.payload.headers || []).find((x) => x.name.toLowerCase() === 'message-id');
      messageId = h ? h.value : '';
    } catch (err) { /* keep empty */ }
    return json({ ok: true, id: sent.id, threadId: sent.threadId, messageId: messageId });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

function doGet() {
  return json({ ok: true, service: 'business-module-mailer' });
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once from the editor to grant Gmail permission. */
function authorize() {
  Logger.log(Session.getEffectiveUser().getEmail());
  Gmail.Users.Labels.list('me');
}
