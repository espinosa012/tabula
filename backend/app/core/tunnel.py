"""SSH local port forwarding (``ssh -N -L``) for reaching remote databases.

Uses the system ``ssh`` binary so the user's keys, agent and ``~/.ssh/config``
apply. Password authentication goes through ``sshpass -e`` with the password
in the child's ``SSHPASS`` environment variable, never on the command line.
"""
import os
import shutil
import socket
import subprocess
import time
from typing import List, Optional


def port_open(host: str, port: int, timeout: float = 1.0) -> bool:
    """Return True if something accepts TCP connections on host:port."""
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def free_local_port() -> int:
    """Ask the OS for a free local TCP port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class SSHTunnel:
    """A local forward ``127.0.0.1:local_port -> remote_host:remote_port`` via an SSH server."""

    def __init__(
        self,
        host: str,
        user: Optional[str] = None,
        port: int = 22,
        remote_host: str = "127.0.0.1",
        remote_port: int = 27017,
        local_port: int = 0,
        key_path: Optional[str] = None,
        password: Optional[str] = None,
        timeout: float = 20.0,
    ):
        if not host:
            raise ValueError("The SSH tunnel needs a host.")
        self.host = host
        self.user = user
        self.port = int(port or 22)
        self.remote_host = remote_host or "127.0.0.1"
        self.remote_port = int(remote_port)
        self.local_port = int(local_port or 0)
        self.key_path = key_path
        self.password = password
        self.timeout = timeout
        self.reused = False
        self._proc: Optional[subprocess.Popen] = None

    def build_command(self) -> List[str]:
        """The ssh command line (contains no secrets)."""
        target = f"{self.user}@{self.host}" if self.user else self.host
        cmd = [
            "ssh", "-N",
            "-L", f"127.0.0.1:{self.local_port}:{self.remote_host}:{self.remote_port}",
            "-p", str(self.port),
            "-o", "ExitOnForwardFailure=yes",
            "-o", "ServerAliveInterval=30",
            "-o", "ConnectTimeout=10",
            "-o", "StrictHostKeyChecking=accept-new",
        ]
        if self.key_path:
            cmd += ["-i", os.path.expanduser(self.key_path)]
        if self.password:
            cmd += ["-o", "PreferredAuthentications=password,keyboard-interactive,publickey"]
            cmd = ["sshpass", "-e"] + cmd
        else:
            cmd += ["-o", "BatchMode=yes"]
        cmd.append(target)
        return cmd

    def start(self) -> "SSHTunnel":
        """Open the tunnel, or reuse whatever already listens on a fixed local port."""
        if self.local_port and port_open("127.0.0.1", self.local_port):
            self.reused = True
            return self
        if not self.local_port:
            self.local_port = free_local_port()
        if not shutil.which("ssh"):
            raise RuntimeError("The 'ssh' command is not available.")
        env = dict(os.environ)
        if self.password:
            if not shutil.which("sshpass"):
                raise RuntimeError("SSH password authentication needs 'sshpass' installed.")
            env["SSHPASS"] = self.password
        self._proc = subprocess.Popen(
            self.build_command(),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            if self._proc.poll() is not None:
                err = (self._proc.stderr.read() if self._proc.stderr else b"").decode("utf-8", "replace").strip()
                self._proc = None
                raise RuntimeError(f"SSH tunnel to {self.host} failed: {err or 'ssh exited'}")
            if port_open("127.0.0.1", self.local_port, timeout=0.5):
                return self
            time.sleep(0.2)
        self.stop()
        raise RuntimeError(f"SSH tunnel to {self.host} did not open within {self.timeout:.0f}s.")

    def is_alive(self) -> bool:
        if self.reused:
            return port_open("127.0.0.1", self.local_port)
        return self._proc is not None and self._proc.poll() is None

    def stop(self) -> None:
        """Close the tunnel if this object opened it (a reused one is left alone)."""
        proc, self._proc = self._proc, None
        if proc is None or proc.poll() is not None:
            return
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
