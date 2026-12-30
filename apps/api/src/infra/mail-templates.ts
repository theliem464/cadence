function layout(title: string, body: string, cta?: { url: string; label: string }): string {
  const button = cta
    ? `<p style="margin:24px 0"><a href="${cta.url}" style="background:#2563eb;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">${cta.label}</a></p>
       <p style="font-size:12px;color:#64748b;word-break:break-all">Nếu nút không hoạt động, dán liên kết sau vào trình duyệt:<br>${cta.url}</p>`
    : '';
  return `<!doctype html><html lang="vi"><body style="font-family:Arial,Helvetica,sans-serif;background:#f8fafc;padding:24px">
    <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;color:#0f172a">
      <h1 style="font-size:20px;margin-top:0">${title}</h1>
      <div style="line-height:1.6">${body}</div>
      ${button}
      <hr style="border:none;border-top:1px solid #e2e8f0;margin:28px 0">
      <p style="font-size:12px;color:#64748b">Cadence — Ghi chú &amp; Đặt lịch. Email tự động, vui lòng không trả lời.</p>
    </div>
  </body></html>`;
}

export function verifyEmailTemplate(link: string, displayName: string): { subject: string; text: string; html: string } {
  return {
    subject: 'Xác thực email của bạn — Cadence',
    text: `Xin chào ${displayName},\n\nHãy xác thực email bằng liên kết sau (hết hạn sau 24 giờ):\n${link}\n\nNếu bạn không tạo tài khoản, hãy bỏ qua email này.`,
    html: layout('Xác thực email', `<p>Xin chào ${escapeHtml(displayName)},</p><p>Hãy xác thực email của bạn để sử dụng đầy đủ tính năng (liên kết hết hạn sau 24 giờ).</p>`, { url: link, label: 'Xác thực email' }),
  };
}

export function resetPasswordTemplate(link: string, displayName: string): { subject: string; text: string; html: string } {
  return {
    subject: 'Đặt lại mật khẩu — Cadence',
    text: `Xin chào ${displayName},\n\nLiên kết đặt lại mật khẩu (chỉ dùng 1 lần, hết hạn sau 15 phút):\n${link}\n\nNếu bạn không yêu cầu, hãy bỏ qua email này.`,
    html: layout('Đặt lại mật khẩu', `<p>Xin chào ${escapeHtml(displayName)},</p><p>Chúng tôi nhận được yêu cầu đặt lại mật khẩu. Liên kết chỉ dùng 1 lần và hết hạn sau 15 phút.</p>`, { url: link, label: 'Đặt lại mật khẩu' }),
  };
}

export function adminPasswordLinkTemplate(link: string, displayName: string): { subject: string; text: string; html: string } {
  return {
    subject: 'Thiết lập mật khẩu tài khoản Cadence',
    text: `Xin chào ${displayName},\n\nQuản trị viên đã tạo tài khoản cho bạn. Hãy đặt mật khẩu bằng liên kết sau (hết hạn sau 15 phút):\n${link}`,
    html: layout('Thiết lập mật khẩu', `<p>Xin chào ${escapeHtml(displayName)},</p><p>Quản trị viên đã tạo tài khoản cho bạn. Hãy đặt mật khẩu để bắt đầu sử dụng (liên kết hết hạn sau 15 phút).</p>`, { url: link, label: 'Đặt mật khẩu' }),
  };
}

export function notificationEmailTemplate(title: string, body: string, url?: string): { subject: string; text: string; html: string } {
  const safeTitle = escapeHtml(title);
  const safeBody = escapeHtml(body).replace(/\n/g, '<br>');
  return {
    subject: title,
    text: `${body}${url ? `\n\n${url}` : ''}`,
    html: layout(safeTitle, `<p>${safeBody}</p>`, url ? { url, label: 'Mở trong Cadence' } : undefined),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
}