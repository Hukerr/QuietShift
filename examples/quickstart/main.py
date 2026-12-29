"""A small Tk application that can hand over an unsaved note."""
import tkinter as tk

from quietshift_tk import run
from edition import caption


class Note:
    def __init__(self, root, host):
        self.host = host
        root.title("QuietShift · 便笺")
        root.geometry("560x360")
        root.minsize(400, 240)
        root.configure(bg="#eff7f5")
        self.title = tk.Label(root, bg="#eff7f5", fg="#126d60", font=("TkDefaultFont", 14, "bold"))
        self.title.pack(anchor="w", padx=20, pady=(18, 8))
        self.note = tk.Text(root, wrap="word", font=("TkDefaultFont", 13), padx=14, pady=12,
                            borderwidth=0, highlightthickness=1, highlightcolor="#12846f")
        tk.Label(root, text="写几句话，停笔片刻。关闭窗口后清空草稿。", bg="#eff7f5",
                 fg="#435f5d", wraplength=360, justify="left").pack(side="bottom", anchor="w", padx=20, pady=14)
        self.note.pack(fill="both", expand=True, padx=20)
        self.note.bind("<<Modified>>", self.changed)
        self.note.bind("<KeyRelease>", host.changed)
        self.note.bind("<ButtonRelease-1>", host.changed)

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
        if enabled:
            self.note.focus_set()

    def is_busy(self):
        # In a real app also check for transactions, drag operations and modal dialogs.
        return False

    def health_check(self):
        return self.host.active and self.note.winfo_viewable()

    def on_job(self, op):
        if op == "inspect":
            return {"note": self.capture(), "title": self.title.cget("text")}
        raise ValueError("Unknown operation")


if __name__ == "__main__":
    run(Note)
