from pathlib import Path
import sys
import tkinter as tk
from tkinter import ttk

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'assist'), str(ROOT / 'platforms/python'), str(ROOT / 'integration/tests')]
from isolate import current_desktop  # noqa: E402
from quietshift_tk import _window  # noqa: E402
from quietshift_assist.state import Windows  # noqa: E402


def scenario(root):
    w = Windows(root)
    root.geometry('535x410+30+40')
    child = tk.Toplevel(root)
    child.geometry('390x220+720+65')
    box = tk.Text(child, exportselection=False)
    box.pack(expand=True, fill='both')
    field = ttk.Entry(root, exportselection=False)
    field.pack()
    code = tk.Entry(root, show='*')
    code.pack()
    combo = ttk.Combobox(root, values=['China', 'India'], state='readonly')
    combo.pack()
    split = ttk.Panedwindow(root, orient='horizontal')
    split.pack(expand=True, fill='both')
    items = tk.Listbox(split, exportselection=False)
    tree = ttk.Treeview(split)
    split.add(items)
    split.add(tree)
    for i in range(126):
        items.insert('end', str(i))
        tree.insert('', 'end', iid=f'r{i}', text=str(i))
    root.update()
    code.insert(0, 'top secret')
    assert w.busy() and 'top secret' not in str(w.snapshot())
    code.delete(0, 'end')
    assert not w.busy()
    child.grab_set()
    assert w.busy()
    child.grab_release()
    box.insert('1.0', '账本🍵\n' * 200 + '\n\n')
    box.mark_set('insert', '37.1')
    box.tag_add('sel', '37.1', '39.1')
    box.yview('34.0')
    combo.current(1)
    split.sashpos(0, 201)
    field.insert(0, '0123.60')
    field.selection_range(2, 6)
    field.icursor(2)
    tree.selection_set(['r36', 'r42'])
    tree.focus('r42')
    tree.yview_moveto(.19)
    items.selection_set(30)
    items.yview_moveto(.19)
    box.focus_force()
    root.update()
    w.track(box)
    old = w.snapshot()
    field.delete(0, 'end')
    split.sashpos(0, 148)
    combo.current(0)
    box.delete('1.0', 'end')
    items.selection_clear(0, 'end')
    tree.selection_set('')
    tree.yview_moveto(.8)
    child.withdraw()
    root.update()
    w.apply(old, lambda: None)
    w.reveal()
    root.after(80, root.quit)
    root.mainloop()
    now = w.snapshot()
    for key in old['fields']:
        a, b = old['fields'][key], now['fields'][key]
        assert a == b, (key, a, b)
    assert now['windows'] == old['windows'], (old['windows'], now['windows'])
    assert now == old and root.focus_displayof() == box, (w.focus, root.focus_displayof())
    def make_detail():
        dialog = tk.Toplevel(root, name='details')
        tk.Entry(dialog, name='address').pack()
        return dialog

    w.factories['customer'] = make_detail
    dialog = w.name(make_detail(), 'customer')
    root.update()
    item = dialog.children['address']
    item.insert(0, '浙江 🍵')
    w.track(item)
    old = w.snapshot()
    for _ in range(2):
        dialog.destroy()
        w.apply(old, lambda: None)
        dialog = w.fields()['customer']
        root.update_idletasks()
        assert dialog.state() == 'withdrawn', 'The new dialog must stay hidden until engage'
        w.reveal()
        root.update()
        assert dialog.children['address'].get() == '浙江 🍵' and dialog.winfo_viewable()
    print('PASS restored a dynamically rebuilt window twice')
    print('PASS two real HWNDs, focus, grab, password, Unicode, final newlines, textbox, list, split, filter, tree')


if __name__ == '__main__':
    assert current_desktop().startswith('LeafTest')
    _window.prepare()
    root = tk.Tk()
    try:
        scenario(root)
    finally:
        root.destroy()
