// 界面语言：在中文界面渲染完成后，把页面上的中文替换成英文，并记住用户的选择。
// 代码、用户输入的内容（文本框）以及标记了 data-i18n-skip 的区域不翻译。
import { createTranslator } from './i18n-core.js';

const STORAGE_KEY = 'idc-language';
const ATTRIBUTES = ['placeholder', 'title', 'aria-label', 'alt'];
const SKIP_SELECTOR = 'script,style,code,pre,textarea,[contenteditable="true"],[data-i18n-skip]';
// 多行输入框的内容不翻译，但它的 placeholder、title 仍然要翻译。
const ATTRIBUTE_SKIP = 'script,style,code,pre,[contenteditable="true"],[data-i18n-skip]';
// 手工维护的词条在 i18n-en.js，自动翻译的补充词条在 i18n-auto.js；
// 两者都只在英文界面加载，避免中文界面也下载它们。
const dictionary = {};
const patterns = [];
// 通用兜底：形如「动作 #123」的记录行，先翻译动作名再拼回编号。
// 放在所有具体模式之后，具体规则优先。
// 动作名必须确实有译文才改写，避免把用户自己写的「xx #123」当成日志行。
const numberPattern = [/^(.+?) #(\d+)(.*)$/, (match, label, id, rest) => {
  const text = translateEn(label);
  const tail = rest ? translateEn(rest) : '';
  if (text === label && tail === rest) return match;
  return `${text} #${id}${tail}`;
}];
const translateEn = createTranslator({ dict: dictionary, patterns });
let loading;
function loadEnglish() {
  if (!loading) loading = load();
  return loading;
}
async function load() {
  // 先加载人工校对过的词条，自动翻译的补充词条不覆盖它们。
  const [{ en, patterns: rules }, { auto }] = await Promise.all([import('./i18n-en.js'), import('./i18n-auto.js')]);
  Object.assign(dictionary, auto, en);
  patterns.push(...rules, numberPattern);
}

let current = 'zh';
try { current = localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh'; } catch { /* 无法访问本地存储时使用中文 */ }

export const language = () => current;
// params：替换文案里的 {name} 占位符，供代码里拼接的整句使用（不要自己拼半句再翻译）。
export const t = (text, params = {}) => {
  const output = current === 'en' ? translateEn(text) : String(text ?? '');
  return Object.keys(params).reduce((result, name) => result.replaceAll(`{${name}}`, String(params[name])), output);
};

// 记录每个文本节点和属性对应的中文原文，切回中文时据此还原。
const textSources = new Map();
const attrSources = new WeakMap();
const attrElements = new Set();

const skipped = (node) => !node.parentElement || Boolean(node.parentElement.closest(SKIP_SELECTOR));

function translateTextNode(node) {
  if (skipped(node)) return;
  const value = node.nodeValue;
  const source = textSources.get(node);
  if (source !== undefined && value === translateEn(source)) return; // 自己写入的结果
  const next = translateEn(value);
  if (next !== value) { textSources.set(node, value); node.nodeValue = next; }
  else textSources.delete(node);
}

function translateElement(element) {
  if (element.matches?.(ATTRIBUTE_SKIP)) return;
  const names = [...ATTRIBUTES];
  if (element.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(element.type)) names.push('value');
  for (const name of names) {
    const value = element.getAttribute(name);
    if (value === null) continue;
    const sources = attrSources.get(element);
    const source = sources?.[name] ?? value;
    if (value === translateEn(source)) continue;
    const next = translateEn(value);
    if (next !== value) {
      attrSources.set(element, { ...(sources || {}), [name]: value });
      attrElements.add(element);
      element.setAttribute(name, next);
    } else if (sources?.[name] !== undefined) {
      delete sources[name];
      if (!Object.keys(sources).length) attrElements.delete(element);
    }
  }
}

function walk(node) {
  if (node.nodeType === Node.TEXT_NODE) { translateTextNode(node); return; }
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (node.nodeType === Node.ELEMENT_NODE) translateElement(node);
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
  for (let element = node.nodeType === Node.ELEMENT_NODE ? walker.currentNode : walker.nextNode(); element; element = walker.nextNode()) {
    translateElement(element);
  }
  const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let text = texts.nextNode(); text; text = texts.nextNode()) translateTextNode(text);
}

// 页面重新渲染后，旧文本节点已不在文档里，从记录里清掉，避免越积越多。
function forget(node) {
  if (node.nodeType === Node.TEXT_NODE) { textSources.delete(node); return; }
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (node.nodeType === Node.ELEMENT_NODE) attrElements.delete(node);
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const first = node.nodeType === Node.ELEMENT_NODE ? node.firstChild : node;
  if (!first) return;
  walker.currentNode = first;
  for (let child = first; child; child = walker.nextNode()) {
    if (child.nodeType === Node.TEXT_NODE) textSources.delete(child);
    else attrElements.delete(child);
  }
}

function restore() {
  for (const [node, source] of textSources) if (node.isConnected) node.nodeValue = source;
  textSources.clear();
  for (const element of attrElements) {
    if (!element.isConnected) continue;
    const sources = attrSources.get(element) || {};
    for (const [name, source] of Object.entries(sources)) element.setAttribute(name, source);
  }
  attrElements.clear();
}

// 浏览器标签页标题不在 body 里，单独处理；切回中文时还原。
let titleSource;
function translateTitle() {
  if (titleSource === undefined) titleSource = document.title;
  document.title = translateEn(titleSource);
}
function restoreTitle() {
  if (titleSource === undefined) return;
  document.title = titleSource;
  titleSource = undefined;
}

function updateToggles() {
  for (const button of document.querySelectorAll('[data-lang-toggle]')) {
    const label = button.querySelector('span') || button;
    label.textContent = current === 'en' ? '中文' : 'EN';
    button.setAttribute('aria-pressed', String(current === 'en'));
    button.setAttribute('aria-label', current === 'en' ? '切换到中文' : 'Switch to English');
  }
  document.documentElement.lang = current === 'en' ? 'en' : 'zh-CN';
}

export async function setLanguage(next) {
  current = next === 'en' ? 'en' : 'zh';
  try { localStorage.setItem(STORAGE_KEY, current); } catch { /* 无法访问本地存储时仅本次有效 */ }
  if (current === 'en') await loadEnglish();
  updateToggles();
  if (current === 'en') { walk(document.body); translateTitle(); }
  else { restore(); restoreTitle(); }
  window.dispatchEvent(new CustomEvent('idc-language-change', { detail: current }));
}

if (typeof MutationObserver !== 'undefined' && document.body) {
  new MutationObserver((records) => {
    if (current !== 'en') return;
    for (const record of records) {
      if (record.type === 'childList') {
        for (const node of record.removedNodes) forget(node);
        for (const node of record.addedNodes) walk(node);
      } else if (record.type === 'characterData') translateTextNode(record.target);
      else if (record.type === 'attributes') translateElement(record.target);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
}

if (current === 'en' && document.body) { await loadEnglish(); walk(document.body); translateTitle(); }
updateToggles();
