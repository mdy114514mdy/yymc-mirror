#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""WebGL2 拿不到时的降级与诊断（main 分支）。

1) 创建上下文的参数换成四级回退链（high-performance → default → conservative → 浏览器默认），
   某一级失败继续试下一级，只有全失败才报错；
2) 全失败时不只丢一句「启动失败」，而是渲染一块诊断面板：UA、四组尝试结果、WebGL1 是否可用、
   软件渲染与否、以及按顺序的处理步骤，带「复制报告」和「重试」。

用法：python tools/patch_gl2_fallback.py [--check]
幂等：文件里已有 __yymcGLContext 就跳过。
"""
import io
import os
import re
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, 'game', 'OpusMC.v6.html')
MARK = '__yymcGLContext'

OLD_CTX = """    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    });
    if (!gl) throw new Error('WebGL2 不可用');
"""

NEW_CTX = """    const gl = __yymcGLContext(canvas);
    if (!gl) {
      const err = new Error('WebGL2 不可用');
      err.yymcGL = true;
      throw err;
    }
"""

OLD_FAIL = """    d.textContent = '启动失败：' + (e && e.message || e) + '\\n\\n请使用最新版 Chrome / Edge / Firefox 浏览器打开，并确保已启用 WebGL2 / 硬件加速。';
"""

NEW_FAIL = """    if (e && e.yymcGL) {
      __yymcGLFail();
      return;
    }
    d.textContent = '启动失败：' + (e && e.message || e) + '\\n\\n请使用最新版 Chrome / Edge / Firefox 浏览器打开，并确保已启用 WebGL2 / 硬件加速。';
"""

HELPER = r"""/* ==== js/glfallback.js ==== */
'use strict';

// ---------------------------------------------------------------------------
// WebGL2 上下文拿不到时的降级与诊断。
//   ①四级参数回退：某些驱动/虚拟机会因为 powerPreference 或 antialias 直接拒绝；
//   ②全失败时画一块诊断面板（UA / 每组参数的结果 / WebGL1 渲染器 / 处理步骤 / 复制 / 重试），
//     而不是一句「启动失败」——用户把报告贴过来就能定位。
// ---------------------------------------------------------------------------
var __yymcGLTries = [];
function __yymcGLContext(canvas) {
  var tries = [
    ['high-performance', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' }],
    ['default', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false }],
    ['conservative', { antialias: false, alpha: false, depth: true, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false }],
    ['browser-default', {}]
  ];
  __yymcGLTries = [];
  for (var i = 0; i < tries.length; i++) {
    var name = tries[i][0], opt = tries[i][1], gl = null, e = null;
    try {
      gl = canvas.getContext('webgl2', opt);
    } catch (err) {
      e = String(err && err.message || err);
    }
    __yymcGLTries.push({ name: name, ok: !!gl, err: e });
    if (gl) return gl;
  }
  return null;
}

function __yymcGLProbe() {
  var out = { webgl1: false, renderer1: '', err1: '', software: false };
  try {
    var c = document.createElement('canvas');
    var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
    if (gl) {
      out.webgl1 = true;
      var d = gl.getExtension('WEBGL_debug_renderer_info');
      out.renderer1 = String(d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      out.software = /swiftshader|llvmpipe|software|basic render|microsoft basic/i.test(out.renderer1);
    }
  } catch (e) {
    out.err1 = String(e && e.message || e);
  }
  return out;
}

function __yymcGLReport() {
  var p = __yymcGLProbe();
  var L = [];
  L.push('YYMC WebGL2 诊断   ' + new Date().toLocaleString());
  L.push('UA: ' + navigator.userAgent);
  L.push('屏幕: ' + window.innerWidth + 'x' + window.innerHeight + ' @' + (window.devicePixelRatio || 1) + 'x  线程: ' + (navigator.hardwareConcurrency || '?') + '  内存: ' + (navigator.deviceMemory ? navigator.deviceMemory + ' GB+' : '未知'));
  L.push('WebGL2 尝试:');
  for (var i = 0; i < __yymcGLTries.length; i++) {
    var t = __yymcGLTries[i];
    L.push('  - ' + t.name + ': ' + (t.ok ? 'OK' : '失败' + (t.err ? '（' + t.err + '）' : '')));
  }
  L.push('WebGL1: ' + (p.webgl1 ? '可用' : '不可用' + (p.err1 ? '（' + p.err1 + '）' : '')));
  if (p.webgl1) L.push('  GL_RENDERER: ' + p.renderer1);
  L.push('软件渲染: ' + (p.software ? '是' : '否'));
  return L.join('\n');
}

function __yymcGLFail() {
  var p = __yymcGLProbe();
  var report = __yymcGLReport();
  try { console.error(report); } catch (e) {}

  var old = document.getElementById('yymc-gl-fail');
  if (old) old.remove();

  var box = document.createElement('div');
  box.id = 'yymc-gl-fail';
  box.style.cssText = 'position:fixed;inset:0;z-index:2147483647;overflow:auto;background:#0b0f0c;color:#e8efe5;' +
    'font:14px/1.7 -apple-system,"PingFang SC","Microsoft YaHei",sans-serif;padding:26px 22px';

  var rows = __yymcGLTries.map(function (t) {
    return '<tr><td style="color:#93a08d;padding:5px 10px 5px 0">' + t.name + '</td><td style="color:' +
      (t.ok ? '#7ab04a' : '#e0625a') + '">' + (t.ok ? '成功' : '失败' + (t.err ? '（' + t.err + '）' : '')) + '</td></tr>';
  }).join('');

  box.innerHTML =
    '<h1 style="font-size:18px;margin:0 0 6px">这台机器拿不到 WebGL2</h1>' +
    '<p style="color:#93a08d;margin:0 0 16px">YYMC 的渲染只走 WebGL2（引擎用了 VAO / 整数属性 / 纹理数组），没有 WebGL1 版本，所以这一步失败就进不去。</p>' +
    '<div style="background:#111714;border:1px solid rgba(232,239,229,.18);border-radius:8px;padding:12px 14px;margin:0 0 14px">' +
    '<div style="color:#93a08d;margin-bottom:6px">本机情况</div>' +
    '<table style="border-collapse:collapse;width:100%">' + rows +
    '<tr><td style="color:#93a08d;padding:5px 10px 5px 0">WebGL1</td><td style="color:' + (p.webgl1 ? '#d9a441' : '#e0625a') + '">' +
    (p.webgl1 ? '可用（' + (p.software ? '软件渲染：' : '') + p.renderer1 + '）' : '不可用') + '</td></tr>' +
    '</table></div>' +
    '<div style="background:#111714;border:1px solid rgba(91,140,58,.45);border-radius:8px;padding:12px 14px;margin:0 0 14px">' +
    '<div style="color:#93a08d;margin-bottom:6px">按顺序试</div>' +
    '<ol style="margin:0;padding-left:20px">' +
    '<li>装这块显卡的官方驱动（不是「微软基本显示适配器」），重启</li>' +
    '<li>浏览器设置里确认「使用硬件加速」是开的；重启浏览器</li>' +
    '<li>Edge/Chrome 桌面快捷方式加参数启动：<code>--ignore-gpu-blocklist --use-angle=d3d11</code></li>' +
    '<li>没有显卡或驱动太老：用 <b>Supermium</b> 或 <b>Firefox ESR 115</b> 打开同一页面</li>' +
    '<li>Win7 / XP 这类系统：浏览器本身给不出 WebGL2，只能换系统或换机器</li>' +
    '</ol></div>' +
    '<textarea id="yymc-gl-report" readonly style="width:100%;box-sizing:border-box;min-height:170px;background:#111714;' +
    'color:#cfe0c6;border:1px solid rgba(232,239,229,.2);border-radius:8px;padding:10px;font:12px/1.5 ui-monospace,Consolas,monospace">' +
    report.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</textarea>' +
    '<div style="margin-top:12px;display:flex;gap:10px;flex-wrap:wrap">' +
    '<button id="yymc-gl-copy" style="height:40px;padding:0 18px;border-radius:999px;border:1px solid #5b8c3a;background:#5b8c3a;color:#0b0f0c;font-weight:700">复制报告</button>' +
    '<button id="yymc-gl-retry" style="height:40px;padding:0 18px;border-radius:999px;border:1px solid rgba(232,239,229,.3);background:transparent;color:#e8efe5">重试</button>' +
    '</div>';
  document.body.appendChild(box);

  var ta = document.getElementById('yymc-gl-report');
  document.getElementById('yymc-gl-copy').onclick = function () {
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    if (!ok && navigator.clipboard) { try { navigator.clipboard.writeText(report); ok = true; } catch (e) {} }
    this.textContent = ok ? '已复制' : '复制失败，手动选中';
  };
  document.getElementById('yymc-gl-retry').onclick = function () { location.reload(); };
}
"""


def main():
    check = '--check' in sys.argv
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    html = io.open(TARGET, encoding='utf-8', newline='').read()
    if MARK in html:
        print('已打过 WebGL2 降级补丁，跳过')
        return 0
    crlf = '\r\n' in html
    fix = (lambda s: s.replace('\n', '\r\n')) if crlf else (lambda s: s)

    for name, s in (('getContext', OLD_CTX), ('启动失败', OLD_FAIL)):
        if html.count(fix(s)) != 1:
            print('锚点「%s」命中 %d 次' % (name, html.count(fix(s))))
            return 2

    html = html.replace(fix(OLD_CTX), fix(NEW_CTX), 1)
    html = html.replace(fix(OLD_FAIL), fix(NEW_FAIL), 1)

    m = html.index('/* ==== js/screens.js ==== */')
    at = html.rindex('<script', 0, m)
    html = html[:at] + fix('<script>\n' + HELPER.rstrip() + '\n</script>\n') + html[at:]

    print('补丁体积 +%d 字节%s' % (len(html.encode('utf-8')) - os.path.getsize(TARGET), '（未写入）' if check else ''))
    if check:
        return 0
    bak = os.path.join(os.path.dirname(ROOT), '_tmp', 'OpusMC.v6.%s.glfallback.bak' % time.strftime('%Y%m%d-%H%M%S'))
    shutil.copy2(TARGET, bak)
    io.open(TARGET, 'w', encoding='utf-8', newline='').write(html)
    print('已写入（备份 %s）' % bak)
    return 0


if __name__ == '__main__':
    sys.exit(main())
