// 页面共享的上下文：登录会话、品牌，以及修改会话的唯一入口。
// 页面函数只读取这里导出的 session；修改会话一律经过 setSession / clearSession。
// 后续把页面拆成独立模块时，只需要依赖这一个文件，而不是 app.js 的模块级变量。
export const defaultBranding = { siteName: 'IDC 控制台', serverUrl: '', asyncTaskUrl: '', docsUrl: '/api-docs.md', logoUrl: '', footerText: '', aboutHtml: '', homeContent: '', userAgreement: '', privacyPolicy: '', availabilityEnabled: true, availabilityProbeNodes: true, availabilityNote: '', helpEnabled: true, helpIntro: '', helpShowApiDocs: true };
export let session = { user: null, csrf: null, branding: null, authOptions: null };
export const brand = () => ({ ...defaultBranding, ...(session.branding || {}) });
export const brandName = () => brand().siteName || 'IDC 控制台';
export const isAdmin = user => ['admin', 'super_admin'].includes(user?.role);

// 替换整个会话（登录、OAuth 回调、改密后）。服务端返回的 branding / authOptions 优先，否则沿用已有值。
export function setSession(result) {
  session = { ...result, branding: result.branding || session.branding, authOptions: result.authOptions || session.authOptions };
  return session;
}
// 退出登录或会话失效：清掉用户和请求令牌，保留品牌与登录选项以便登录页继续使用。
export function clearSession() {
  session = { user: null, csrf: null, branding: session.branding, authOptions: session.authOptions };
  return session;
}
// 接口请求需要带上会话里的 CSRF 令牌。
export const csrfToken = () => session.csrf;
