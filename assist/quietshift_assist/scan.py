"""Conservative Tk project inspection. All analysis is syntax-only."""
from __future__ import annotations

import ast
import hashlib
import keyword
import os
from pathlib import Path
import re
import sys
import unicodedata


def linked(path):
    return path.is_symlink() or getattr(path, 'is_junction', lambda: False)() or (
        os.name == 'nt' and bool(getattr(path.lstat(), 'st_file_attributes', 0) & 1024))


def symbol(node, aliases):
    if isinstance(node, ast.Name):
        return aliases.get(node.id, node.id)
    if isinstance(node, ast.Attribute):
        return symbol(node.value, aliases) + '.' + node.attr
    return ''


def imports(tree):
    names = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for imp in node.names:
                names[imp.asname or imp.name.split('.')[0]] = imp.name if imp.asname else imp.name.split('.')[0]
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            for imp in node.names:
                names[imp.asname or imp.name] = f'{node.module}.{imp.name}'
    return names


def inspect_package(source):
    source = Path(source).absolute()
    if linked(source) or not source.is_dir():
        raise ValueError('请选择普通 Python 包目录')
    findings, files, data = [], {}, {}
    roots, repositories, connects = [], [], 0
    package = (source / '__init__.py').is_file()
    prefix = source.name if package else ''
    count = 0
    seen = set()
    modules = {prefix} if package else {p.stem for p in source.iterdir()
                                       if p.is_dir() or p.suffix == '.py'}

    def report(level, code, suggestion, line=1):
        findings.append(dict(file=rel, line=line, level=level, code=code, suggestion=suggestion))

    def block(code, suggestion, line=1):
        report('block', code, suggestion, line)

    def review(code, suggestion, line=1):
        report('review', code, suggestion, line)

    rel = '.'
    for folder, dirs, names in os.walk(source, onerror=lambda exc: (_ for _ in ()).throw(exc)):
        dirs.sort()
        path = Path(folder)
        for name in sorted(dirs + names):
            file = path / name
            rel = file.relative_to(source).as_posix()
            count += 1
            if count > 4000 or len(file.parts) - len(source.parts) > 16:
                raise ValueError('目录过大，请仅指定应用源码包')
            if linked(file):
                if name in dirs:
                    dirs.remove(name)
                block('LINK', '不要通过链接或重解析点导入文件')
                continue
            if name in dirs:
                if name.startswith('.') or name in {'__pycache__', 'build', 'dist', 'venv', 'node_modules'}:
                    dirs.remove(name)
                continue
            suffix = file.suffix.lower()
            if suffix != '.py':
                if suffix in {'.sqlite', '.sqlite3', '.db', '.pem', '.key', '.pfx'} or name.startswith('.env'):
                    review('LOCAL', '已排除数据或凭据文件，请留在私有目录')
                elif not name.startswith('.'):
                    review('ASSET', '仅导入 Python 源文件，请单独确认运行资源')
                continue
            output = '/'.join(filter(bool, (prefix, rel)))
            module = Path(output).with_suffix('').parts
            if (file.suffix != '.py' or output.upper() in seen or output != unicodedata.normalize('NFC', output)
                    or any(re.fullmatch(r'con|nul|aux|prn|lpt\d|com\d|quietshift|node_modules', s, re.I)
                           for s in module)
                    or not file.is_file() or file.stat().st_nlink != 1 or len(output) > 155 or
                    any(not s.isidentifier() or keyword.iskeyword(s) for s in module) or
                    module[0].lower() in {'quietshift_assist', 'quietshift_tk', 'adapter', *sys.stdlib_module_names}):
                block('PATH', '请使用独立、合法且不遮蔽标准库的 Python 模块')
                continue
            if len(files) >= 220 or file.stat().st_size > 2**20:
                block('LIMIT', '限制为 220 个模块，每个模块不超过 1 MiB')
                continue
            raw = file.read_bytes()
            if re.search(rb'-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----', raw):
                block('PRIVATE', '请从源码中移除私钥')
                continue
            try:
                tree = ast.parse(raw, filename=rel)
                compile(tree, rel, 'exec')
            except (SyntaxError, ValueError) as error:
                block('SYNTAX', '请先修正无法解析的 Python 文件', getattr(error, 'lineno', None) or 1)
                continue
            seen.add(output.upper())
            files[output] = hashlib.sha256(raw).hexdigest()
            data[output] = raw
            aliases = imports(tree)
            for item in ast.walk(tree):
                if isinstance(item, ast.ImportFrom) and not item.level:
                    imports_here = [item.module or '']
                elif isinstance(item, ast.Import):
                    imports_here = [s.name for s in item.names]
                else:
                    continue
                for missing in sorted({name.split('.')[0] for name in imports_here} - sys.stdlib_module_names - modules):
                    review('DEPENDENCY', f'请确认隔离解释器内已安装运行依赖 {missing}', item.lineno)
            if any(name == 'tkinter.*' for name in aliases.values()):
                review('WILDCARD', '请显式导入 Tk 类以便识别窗口')
            base = '.'.join(module[:-1] if module[-1] == '__init__' else module)
            for node in tree.body:
                if not isinstance(node, ast.ClassDef):
                    if (module[-1] != '__main__' and isinstance(node, (ast.Expr, ast.Assign, ast.AnnAssign))
                            and isinstance(node.value, ast.Call)):
                        target = symbol(node.value.func, aliases)
                        if target in {'tkinter.Tk', 'sqlite3.connect', 'open', 'os.system', 'subprocess.Popen'} \
                                or target.endswith(('.mainloop', '.start')):
                            block('STARTUP', '将启动、窗口创建及写入放入受控入口函数', node.lineno)
                        else:
                            review('IMPORT', '检查导入时的函数调用是否有外部副作用', node.lineno)
                    continue
                init = next((item for item in node.body if isinstance(item, ast.FunctionDef)
                             and item.name == '__init__'), None)
                args = [] if not init else [*init.args.posonlyargs, *init.args.args][1:]
                if module[-1] == '__main__' and not base:
                    block('ENTRY', '请将入口类移入可导入模块', node.lineno)
                if any(symbol(b, aliases) == 'tkinter.Tk' for b in node.bases):
                    focus = {c.func.value.attr for c in ast.walk(node)
                             if isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
                             and c.func.attr == 'focus_set' and isinstance(c.func.value, ast.Attribute)
                             and symbol(c.func.value.value, {}) == 'self'}
                    roots.append(dict(module=base, name=node.name, args=len(args),
                                      initial_focus=next(iter(focus)) if len(focus) == 1 else None,
                                      refresh=any(isinstance(it, ast.FunctionDef) and it.name == 'refresh' and
                                                  len(it.args.args) == 1 for it in node.body)))
                    if init and (any(d is None for d in init.args.kw_defaults) or init.args.vararg):
                        block('CTOR', '窗口构造函数需要手工提供参数', init.lineno)
                if init:
                    for item in ast.walk(init):
                        if not isinstance(item, (ast.Assign, ast.AnnAssign)) or not isinstance(item.value, ast.Call):
                            continue
                        dest = item.target if isinstance(item, ast.AnnAssign) else item.targets[0]
                        if symbol(item.value.func, aliases) != 'sqlite3.connect':
                            continue
                        if (len(args) != 1 or any(d is None for d in init.args.kw_defaults)
                                or not isinstance(dest, ast.Attribute) or
                                symbol(dest.value, {}) != 'self' or len(item.value.args) != 1 or item.value.keywords
                                or symbol(item.value.args[0], {}) != args[0].arg):
                            block('CONNECTION', '仅自动适配接收单一路径的单连接仓库', item.lineno)
                        else:
                            repositories.append(dict(module=base, name=node.name, attribute=dest.attr))
            for item in ast.walk(tree):
                if isinstance(item, ast.Constant) and isinstance(item.value, str):
                    if re.search(r'\bPRAGMA\s+(?!foreign_keys\b|recursive_triggers\b)', item.value, re.I):
                        review('PRAGMA', '复核连接级设置，写权限交接会重新打开 SQLite 连接', item.lineno)
                    if re.search(r'\b(?:ALTER\s+TABLE|DROP\s+(?:TABLE|INDEX)|ATTACH\s+DATABASE)\b', item.value, re.I):
                        block('MIGRATION', '请将破坏性结构变更与版本交接分开执行', item.lineno)
                elif isinstance(item, ast.Call):
                    name = symbol(item.func, aliases)
                    last = name.split('.')[-1]
                    line = item.lineno
                    if name == 'sqlite3.connect':
                        connects += 1
                        review('SQLITE', '仓库需支持内存初始化、固定结构及单一连接，写权限由 SDK 切换', line)
                    elif name == 'tkinter.Toplevel':
                        review('WINDOW', '检查动态创建的子窗口是否提供复建工厂', line)
                    elif last in {'after', 'after_idle', 'trace_add', 'create_task', 'Thread', 'Process', 'Popen'}:
                        review('ASYNC', '暂停后台写入，长任务应交给常驻进程', line)
                    elif last in {'mainloop', 'destroy', 'quit', 'exit', '_exit', 'protocol'}:
                        review('LIFETIME', '交由宿主管理主循环与关闭动作', line)
                    elif name in {'print', 'input', 'sys.stdout.write'}:
                        review('STDIO', '标准输入输出用于交接协议，日志请使用 stderr', line)
                    elif last in {'showerror', 'askyesno', 'showinfo', 'asksaveasfilename', 'grab_set', 'wait_window'}:
                        review('MODAL', '模态操作需在结束后再交接', line)
                    elif last in {'RegisterHotKey', 'Shell_NotifyIconW', 'add_hotkey', 'Icon'}:
                        review('SHELL', '将托盘、通知和快捷键交给常驻进程', line)
                    elif last in {'write_bytes', 'write_text', 'open', 'remove', 'unlink', 'replace'}:
                        review('IO', '确认文件输出仅由活动窗口执行', line)
                    elif last in {'exec', 'eval', '__import__', 'import_module'}:
                        review('DYNAMIC', '动态加载的代码需要单独审查', line)
                    if last in {'Entry', 'Spinbox', 'Combobox'} and any(
                            a.arg == 'show' and not (isinstance(a.value, ast.Constant) and not a.value.value)
                            for a in item.keywords):
                        review('SENSITIVE', '密码框不保存，有内容时暂停交接', line)
    rel = '.'
    if len(roots) != 1:
        block('ROOT', '需要一个可导入的 tkinter.Tk 子类')
    if len(repositories) > 1 or len(repositories) != connects:
        block('REPOSITORY', '存在多个或无法识别的 SQLite 连接，请手工配置')
    if roots and roots[0]['args'] != len(repositories):
        block('INJECT', '窗口需无参数或只接收一个仓库对象')
    if any(not e['module'] or e['module'].endswith('__main__') for e in roots + repositories):
        block('ENTRY', '请将启动逻辑与可导入的类分开')
    return dict(format='quietshift/assist/1', ready=not any(r['level'] == 'block' for r in findings),
                roots=roots, repositories=repositories, files=files,
                findings=sorted(findings, key=lambda r: (r['file'], r['line'], r['code']))), data
