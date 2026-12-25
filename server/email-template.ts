interface EmailTemplate {
  title: string;
  preview: string;
  body: string;
  action?: { label: string; url: string };
  note?: string;
}

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

const wrap = "overflow-wrap:anywhere;word-wrap:break-word;word-break:break-word";

/** Email clients need the essential layout inline. All dynamic copy is literal text. */
export function renderEmail({ title, preview, body, action, note }: EmailTemplate) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>a:focus{outline:3px solid #0e7c86;outline-offset:3px}</style>
</head>
<body style="margin:0;background:#f3f6f8;color:#273553;font-family:Arial,Helvetica,sans-serif">
  <div aria-hidden="true" style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(preview)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;table-layout:fixed;background:#f3f6f8">
    <tr><td align="center" style="padding:24px 12px">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;table-layout:fixed;text-align:left;background:#ffffff;border:1px solid #d9e2ea;border-radius:12px">
        <tr><td style="padding:20px 24px;background:#273553;color:#ffffff;border-radius:11px 11px 0 0">
          <p style="font-size:20px;line-height:26px;font-weight:bold;margin:0">Neander Goals &amp; OKRs</p>
        </td></tr>
        <tr><td style="padding:24px;${wrap}">
          <h1 style="font-size:24px;line-height:32px;margin:0 0 12px;${wrap}">${escapeHtml(title)}</h1>
          <p data-email-body style="font-size:16px;line-height:25px;margin:0;white-space:pre-wrap;${wrap}">${escapeHtml(body)}</p>
          ${action ? `<p style="margin:20px 0 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;box-sizing:border-box;max-width:100%;padding:12px 16px;border-radius:6px;background:#273553;color:#ffffff;font-size:16px;line-height:20px;font-weight:bold;text-decoration:underline;${wrap}">${escapeHtml(action.label)}</a></p>` : ""}
          ${note ? `<p style="font-size:14px;line-height:22px;color:#43546a;margin:14px 0 0;${wrap}">${escapeHtml(note)}</p>` : ""}
        </td></tr>
        <tr><td style="padding:14px 24px;border-top:1px solid #d9e2ea;color:#43546a;font-size:13px;line-height:20px">
          Sent by Neander Goals &amp; OKRs for activity in your workspace.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}
