"""A small Tk host. A shared monotonic origin keeps the timer running across PIDs."""
import json
import os
import queue
import sys
import threading
import time
import tkinter as tk

VERSION = 1
PID = os.getpid()
MAIL = queue.Queue(maxsize=150)


def now():
    return time.monotonic_ns() // 1_000_000


def send(**fields):
    sys.stdout.buffer.write(json.dumps(fields, ensure_ascii=False).encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def read_input():
    try:
        for line in sys.stdin.buffer:
            MAIL.put(json.loads(line))
    finally:
        MAIL.put(None)


def clock(ms):
    return f"{ms // 60000:02d}:{ms // 1000 % 60:02d}.{ms // 10 % 100:02d}"


class Timer:
    def __init__(self):
        self.root = None
        self.geometry = "510x345"
        self.state = dict(schema=1, start=now(), offset=0, laps=0, last=None)
        self.changed = 0
        self.active = False

    def create_window(self):
        self.root = w = tk.Tk()
        w.withdraw()
        w.title("QuietShift · 专注计时")
        w.geometry(self.geometry)
        w.minsize(490, 335)
        w.configure(bg="#f2f5ef")
        w.protocol("WM_DELETE_WINDOW", lambda: send(event="quit"))
        tk.Label(w, text=f"QuietShift    /    专注计时    ·    Tk v{VERSION}    ·    PID {PID}",
                 bg="#f2f5ef", fg="#315c50", font=("Microsoft YaHei UI", 11)).pack(pady=(30, 8))
        self.display = tk.Label(w, bg="#f2f5ef", fg="#164d44", font=("Consolas", 42, "bold"))
        self.display.pack()
        self.record = tk.Label(w, bg="#f2f5ef", fg="#425f55", font=("Microsoft YaHei UI", 11))
        self.record.pack(pady=(6, 20))
        bar = tk.Frame(w, bg="#f2f5ef")
        bar.pack()
        self.toggle = self.button(bar, "暂停", self.pause)
        self.mark = self.button(bar, "记一圈", self.lap)
        self.paint()

    @staticmethod
    def button(bar, label, command):
        btn = tk.Button(bar, width=10, text=label, command=command, state="disabled",
                        bg="#164d44", fg="white", relief="flat", pady=7,
                        font=("Microsoft YaHei UI", 11))
        btn.pack(side="left", padx=6)
        return btn

    def enable(self, active):
        self.active = active
        if not self.root:
            return
        for button in (self.toggle, self.mark):
            button.config(state="normal" if active else "disabled")

    def elapsed(self):
        start = self.state["start"]
        return self.state["offset"] + (0 if start is None else now() - start)

    def publish(self):
        self.changed = now()
        send(event="state", data=self.state)

    def pause(self):
        if self.state["start"] is None:
            self.state["start"] = now()
        else:
            self.state.update(offset=self.elapsed(), start=None)
        self.publish()

    def lap(self):
        self.state.update(laps=self.state["laps"] + 1, last=self.elapsed())
        self.publish()

    def paint(self):
        self.display.config(text=clock(self.elapsed()))
        self.toggle.config(text="继续" if self.state["start"] is None else "暂停")
        last = self.state["last"]
        text = "计时中可以记圈，升级后继续" if last is None else f"第 {self.state['laps']} 圈    {clock(last)}"
        self.record.config(text=text)
        self.root.after(33, self.paint)

    def capture(self):
        return {"state": self.state, "bounds": self.root.geometry()}

    def handle(self, method, params):
        w = self.root
        if method == "hello":
            return dict(protocol="quietshift/desktop/1", version=VERSION, pid=PID)
        if method == "restore":
            self.enable(False)
            if params:
                state = params["state"]
                if state.get("schema") != 1 or set(state) != set(self.state):
                    raise ValueError("Incompatible timer")
                self.state = state
                if params["bounds"]:
                    self.geometry = params["bounds"]
                    if w:
                        w.geometry(self.geometry)
        elif method == "show":
            if w is None:
                self.create_window()
                w = self.root
            w.update_idletasks()
            if sys.platform == "win32":
                w.iconify()  # give a withdrawn Tk window a normal restore event
            w.deiconify()
            w.lift()
            w.focus_force()
        elif method == "hide":
            self.enable(False)
            w.withdraw()
        elif method == "engage":
            self.enable(True)
            self.publish()
        elif method == "health":
            return self.active and w.state() != "withdrawn"
        elif method == "freeze":
            self.enable(False)
            return self.capture()
        elif method == "snapshot":
            if params and params.get("afterFocus"):
                self.enable(False)
            elif now() - self.changed < 350 or w.state() != "normal" or w.focus_displayof() is None:
                return {"busy": True}
            return self.capture()
        elif method == "job":
            if params == "mark":
                self.mark.invoke()
            elif params == "pause":
                self.toggle.invoke()
            elif params != "inspect":
                raise ValueError("Unknown job")
            return dict(self.capture(), ms=self.elapsed(), pid=PID, enabled=self.active)
        else:
            raise ValueError("Unknown command")
        return True

    def dispatch(self, msg):
        try:
            result = self.handle(msg["method"], msg.get("params"))
            if msg["method"] == "show" and msg["params"].get("verifyFocus"):
                self.root.after(60, lambda: send(id=msg["id"], result=self.root.focus_displayof() is not None))
            else:
                send(id=msg["id"], result=result)
        except Exception as error:
            send(id=msg["id"], error=str(error))

    def tick(self):
        for _ in range(16):
            try:
                msg = MAIL.get_nowait()
            except queue.Empty:
                break
            if msg is None:
                self.root.destroy()
                return
            self.dispatch(msg)
        self.root.after(8, self.tick)

    def run(self):
        # On Windows even a withdrawn Tk root can take foreground focus.
        # Preload the interpreter and restore state first, create Tk on show.
        while self.root is None:
            line = sys.stdin.buffer.readline()
            if not line:
                return
            self.dispatch(json.loads(line))
        threading.Thread(target=read_input, daemon=True).start()
        self.root.after_idle(self.tick)
        self.root.mainloop()


if __name__ == "__main__":
    Timer().run()
