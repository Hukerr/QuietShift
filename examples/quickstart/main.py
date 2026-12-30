"""A small Tk application that can hand over an unsaved note."""
import tkinter as tk
from tkinter import ttk

from quietshift_tk import run
from edition import caption


INTERVALS = {
    "default": "跟随应用", "1s": "1 秒（演示）", "1m": "1 分钟", "5m": "5 分钟", "15m": "15 分钟",
    "30m": "30 分钟", "1h": "1 小时", "6h": "6 小时", "24h": "24 小时", "off": "关闭",
}


class Note:
    def __init__(self, root, host):
        self.host = host
        root.title("QuietShift · 便笺")
        root.geometry("580x410")
        root.minsize(470, 270)
        root.configure(bg="#eff7f5")
        self.title = tk.Label(root, bg="#eff7f5", fg="#126d60", font=("TkDefaultFont", 14, "bold"))
        self.title.pack(anchor="w", padx=20, pady=(18, 8))
        self.note = tk.Text(root, wrap="word", font=("TkDefaultFont", 13), padx=14, pady=12,
                            borderwidth=0, highlightthickness=1, highlightcolor="#12846f")
        tk.Label(root, text="写几句话，停笔片刻。关闭窗口后清空草稿。", bg="#eff7f5",
                 fg="#435f5d", wraplength=360, justify="left").pack(side="bottom", anchor="w", padx=20, pady=14)
        self.settings = None
        self.pending = False
        if host.tasks:
            row = tk.Frame(root, bg="#eff7f5")
            row.pack(side="bottom", fill="x", padx=20, pady=(12, 0))
            tk.Label(row, text="自动检查更新", bg="#eff7f5", fg="#254841").pack(side="left")
            self.settings = ttk.Combobox(row, state="readonly", width=16, values=list(INTERVALS.values()))
            self.settings.pack(side="left", padx=10)
            self.settings.bind("<<ComboboxSelected>>", self.select)
            self.check = ttk.Button(row, text="立即检查", command=lambda: self.request("check"))
            self.check.pack(side="right")
        self.note.pack(fill="both", expand=True, padx=20)
        self.note.bind("<<Modified>>", self.changed)
        self.note.bind("<KeyRelease>", host.changed)
        self.note.bind("<ButtonRelease-1>", host.changed)

    def select(self, _event):
        choice = list(INTERVALS)[self.settings.current()]
        self.request("set", interval=choice)
        self.note.focus_set()

    def request(self, action, **args):
        if self.pending or not self.host.active:
            return
        self.pending = True
        self.settings.config(state="disabled")
        self.check.config(state="disabled")
        result = self.host.tasks.submit("interval", "quietshift.checks", dict(action=action, **args))
        result.add_done_callback(self.answer)
        return result

    def answer(self, result):
        self.pending = False
        if not self.host.active or result.cancelled():
            return
        self.settings.config(state="readonly")
        self.check.config(state="normal")
        if result.exception():
            self.settings.set("未保存，请重试")
            return
        row = result.result()
        value = row["choice"]
        name = INTERVALS.get(value, value)
        if value == "default":
            source = row["defaultInterval"]
            name += " · " + INTERVALS.get(source, str(source))
        self.settings.set(name)

    def changed(self, _event):
        if self.note.edit_modified():
            self.note.edit_modified(False)
            self.title.config(text=caption(self.capture()["text"]))
            self.host.changed()

    def capture(self):
        return {"text": self.note.get("1.0", "end-1c"), "cursor": self.note.index("insert")}

    def restore(self, state):
        self.note.config(state="normal")
        self.note.delete("1.0", "end")
        self.note.insert("1.0", state["text"])
        self.note.mark_set("insert", state["cursor"])
        self.note.see("insert")
        self.set_active(self.host.active)
        return self.capture() == state

    def set_active(self, enabled):
        self.note.config(state="normal" if enabled else "disabled")
        self.title.config(text=caption(self.capture()["text"]))
        if self.settings:
            if enabled:
                self.request("status")
            else:
                self.settings.config(state="disabled")
                self.check.config(state="disabled")
        if enabled:
            self.note.focus_set()

    def is_busy(self):
        # In a real app also check for transactions, drag operations and modal dialogs.
        return self.pending or bool(self.note.tk.call("grab", "current", self.note))

    def health_check(self):
        return self.host.active and self.note.winfo_viewable()

    def on_job(self, op):
        if op == "inspect":
            return {"note": self.capture(), "title": self.title.cget("text")}
        if op == "checks" and self.settings:
            return {"pending": self.pending, "choice": self.settings.get()}
        if isinstance(op, dict) and self.settings and op.get("select") in INTERVALS:
            self.settings.set(INTERVALS[op["select"]])
            self.select(None)
            return True
        if op == "manual" and self.settings:
            self.check.invoke()
            return True
        raise ValueError("Unknown operation")


if __name__ == "__main__":
    run(Note)
