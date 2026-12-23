"""Minimal stdlib-only Windows ConPTY launcher for genuine interactive codex.exe.

Never logs secrets, never invokes a shell, and binds the child to a Windows
Job Object (KILL_ON_JOB_CLOSE) so no orphaned codex.exe survives cleanup.
"""
from pathlib import Path
import ctypes
from ctypes import wintypes as w
import json
import os
import subprocess
import sys
import threading
import time

kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)

EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_NO_WINDOW = 0x08000000
CREATE_SUSPENDED = 0x00000004
STARTF_USESTDHANDLES = 0x00000100
PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
JOB_OBJECT_EXTENDED_LIMIT_INFO = 9
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
WAIT_OBJECT_0 = 0x00000000


class SECURITY_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ('nLength', w.DWORD),
        ('lpSecurityDescriptor', w.LPVOID),
        ('bInheritHandle', w.BOOL),
    ]


class STARTUPINFOW(ctypes.Structure):
    _fields_ = [
        ('cb', w.DWORD),
        ('lpReserved', w.LPWSTR),
        ('lpDesktop', w.LPWSTR),
        ('lpTitle', w.LPWSTR),
        ('dwX', w.DWORD),
        ('dwY', w.DWORD),
        ('dwXSize', w.DWORD),
        ('dwYSize', w.DWORD),
        ('dwXCountChars', w.DWORD),
        ('dwYCountChars', w.DWORD),
        ('dwFillAttribute', w.DWORD),
        ('dwFlags', w.DWORD),
        ('wShowWindow', w.WORD),
        ('cbReserved2', w.WORD),
        ('lpReserved2', w.LPVOID),
        ('hStdInput', w.HANDLE),
        ('hStdOutput', w.HANDLE),
        ('hStdError', w.HANDLE),
    ]


class STARTUPINFOEXW(ctypes.Structure):
    _fields_ = [
        ('StartupInfo', STARTUPINFOW),
        ('lpAttributeList', w.LPVOID),
    ]


class PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [
        ('hProcess', w.HANDLE),
        ('hThread', w.HANDLE),
        ('dwProcessId', w.DWORD),
        ('dwThreadId', w.DWORD),
    ]


class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ('PerProcessUserTimeLimit', ctypes.c_int64),
        ('PerJobUserTimeLimit', ctypes.c_int64),
        ('LimitFlags', w.DWORD),
        ('MinimumWorkingSetSize', ctypes.c_size_t),
        ('MaximumWorkingSetSize', ctypes.c_size_t),
        ('ActiveProcessLimit', w.DWORD),
        ('Affinity', ctypes.c_size_t),
        ('PriorityClass', w.DWORD),
        ('SchedulingClass', w.DWORD),
    ]


class IO_COUNTERS(ctypes.Structure):
    _fields_ = [(n, ctypes.c_uint64) for n in (
        'ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount',
        'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount'
    )]


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ('BasicLimitInformation', JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ('IoInfo', IO_COUNTERS),
        ('ProcessMemoryLimit', ctypes.c_size_t),
        ('JobMemoryLimit', ctypes.c_size_t),
        ('PeakProcessMemoryUsed', ctypes.c_size_t),
        ('PeakJobMemoryUsed', ctypes.c_size_t),
    ]


kernel32.CreatePipe.argtypes = [
    ctypes.POINTER(w.HANDLE), ctypes.POINTER(w.HANDLE),
    ctypes.POINTER(SECURITY_ATTRIBUTES), w.DWORD,
]
kernel32.CreatePipe.restype = w.BOOL
kernel32.CreatePseudoConsole.argtypes = [w.DWORD, w.HANDLE, w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
kernel32.CreatePseudoConsole.restype = ctypes.c_long
kernel32.ClosePseudoConsole.argtypes = [w.HANDLE]
kernel32.ClosePseudoConsole.restype = None
kernel32.InitializeProcThreadAttributeList.argtypes = [w.LPVOID, w.DWORD, w.DWORD, ctypes.POINTER(ctypes.c_size_t)]
kernel32.InitializeProcThreadAttributeList.restype = w.BOOL
kernel32.UpdateProcThreadAttribute.argtypes = [
    w.LPVOID, w.DWORD, ctypes.c_size_t, w.LPVOID, ctypes.c_size_t, w.LPVOID, w.LPVOID,
]
kernel32.UpdateProcThreadAttribute.restype = w.BOOL
kernel32.DeleteProcThreadAttributeList.argtypes = [w.LPVOID]
kernel32.DeleteProcThreadAttributeList.restype = None
kernel32.CreateProcessW.argtypes = [
    w.LPCWSTR, w.LPWSTR, w.LPVOID, w.LPVOID, w.BOOL, w.DWORD,
    w.LPVOID, w.LPCWSTR, ctypes.POINTER(STARTUPINFOEXW), ctypes.POINTER(PROCESS_INFORMATION),
]
kernel32.CreateProcessW.restype = w.BOOL
kernel32.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
kernel32.CreateJobObjectW.restype = w.HANDLE
kernel32.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD]
kernel32.SetInformationJobObject.restype = w.BOOL
kernel32.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
kernel32.AssignProcessToJobObject.restype = w.BOOL
kernel32.TerminateJobObject.argtypes = [w.HANDLE, w.UINT]
kernel32.TerminateJobObject.restype = w.BOOL
kernel32.ResumeThread.argtypes = [w.HANDLE]
kernel32.ResumeThread.restype = w.DWORD
kernel32.WaitForSingleObject.argtypes = [w.HANDLE, w.DWORD]
kernel32.WaitForSingleObject.restype = w.DWORD
kernel32.GetExitCodeProcess.argtypes = [w.HANDLE, ctypes.POINTER(w.DWORD)]
kernel32.GetExitCodeProcess.restype = w.BOOL
kernel32.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
kernel32.TerminateProcess.restype = w.BOOL
kernel32.ReadFile.argtypes = [w.HANDLE, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID]
kernel32.ReadFile.restype = w.BOOL
kernel32.WriteFile.argtypes = [w.HANDLE, w.LPCVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID]
kernel32.WriteFile.restype = w.BOOL
kernel32.CloseHandle.argtypes = [w.HANDLE]
kernel32.CloseHandle.restype = w.BOOL


def _rollout_state(sessions_dir: Path) -> str:
    if not sessions_dir.is_dir():
        return ''
    for item in sessions_dir.rglob('rollout-*.jsonl'):
        try:
            raw = item.read_bytes()
        except OSError:
            continue
        if b'"task_complete"' in raw:
            return 'task_complete'
        if b'"turn_aborted"' in raw:
            return 'turn_aborted'
    return ''


def _write_result(result_file: Path, payload: dict) -> None:
    tmp = result_file.with_suffix('.tmp')
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    tmp.replace(result_file)


def run_conpty(spec: dict) -> int:
    exe = spec['exe']
    args = spec['args']
    cwd = spec['cwd']
    codex_home = Path(spec['codexHome'])
    timeout_ms = int(spec['timeoutMs'])
    result_file = Path(spec['resultFile'])

    if not Path(exe).is_file() or not Path(cwd).is_dir():
        _write_result(result_file, {'stage': 'preflight', 'exitCode': -1, 'timedOut': False, 'ptyTail': ''})
        return 10

    sa = SECURITY_ATTRIBUTES(ctypes.sizeof(SECURITY_ATTRIBUTES), None, False)
    in_r, in_w = w.HANDLE(), w.HANDLE()
    out_r, out_w = w.HANDLE(), w.HANDLE()
    if not kernel32.CreatePipe(ctypes.byref(in_r), ctypes.byref(in_w), ctypes.byref(sa), 0):
        return 11
    if not kernel32.CreatePipe(ctypes.byref(out_r), ctypes.byref(out_w), ctypes.byref(sa), 0):
        kernel32.CloseHandle(in_r)
        kernel32.CloseHandle(in_w)
        return 12

    hpc = w.HANDLE()
    packed_coord = (40 << 16) | 120
    hr = kernel32.CreatePseudoConsole(packed_coord, in_r, out_w, 0, ctypes.byref(hpc))
    kernel32.CloseHandle(in_r)
    kernel32.CloseHandle(out_w)
    if hr != 0:
        kernel32.CloseHandle(in_w)
        kernel32.CloseHandle(out_r)
        return 13

    attr_size = ctypes.c_size_t(0)
    kernel32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(attr_size))
    attr_buf = ctypes.create_string_buffer(attr_size.value)
    job = None
    pi = PROCESS_INFORMATION()
    exit_code = -1
    timed_out = False
    rollout_hit = ''
    pty_chunks = bytearray()
    pty_lock = threading.Lock()
    stop_ev = threading.Event()

    try:
        if not kernel32.InitializeProcThreadAttributeList(attr_buf, 1, 0, ctypes.byref(attr_size)):
            return 14
        if not kernel32.UpdateProcThreadAttribute(
            attr_buf, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
            hpc, ctypes.sizeof(w.HANDLE), None, None
        ):
            return 15

        job = kernel32.CreateJobObjectW(None, None)
        if job:
            jinfo = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            jinfo.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            kernel32.SetInformationJobObject(
                job, JOB_OBJECT_EXTENDED_LIMIT_INFO, ctypes.byref(jinfo), ctypes.sizeof(jinfo)
            )

        si = STARTUPINFOEXW()
        si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES
        si.StartupInfo.hStdInput = None
        si.StartupInfo.hStdOutput = None
        si.StartupInfo.hStdError = None
        si.lpAttributeList = ctypes.addressof(attr_buf)

        cmdline = subprocess.list2cmdline([exe, *args])
        cmd_buf = ctypes.create_unicode_buffer(cmdline)
        flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED
        if not kernel32.CreateProcessW(
            exe, cmd_buf, None, None, False, flags, None, cwd, ctypes.byref(si), ctypes.byref(pi)
        ):
            return 16

        if job:
            kernel32.AssignProcessToJobObject(job, pi.hProcess)
        kernel32.ResumeThread(pi.hThread)
        kernel32.CloseHandle(pi.hThread)
        pi.hThread = None

        def reader():
            buf = ctypes.create_string_buffer(4096)
            read_n = w.DWORD(0)
            written_n = w.DWORD(0)
            tail = b''
            dsr_reply = b'\x1b[1;1R'
            while not stop_ev.is_set():
                ok = kernel32.ReadFile(out_r, buf, 4096, ctypes.byref(read_n), None)
                if not ok or read_n.value == 0:
                    break
                chunk = buf.raw[:read_n.value]
                with pty_lock:
                    pty_chunks.extend(chunk)
                    if len(pty_chunks) > 131072:
                        del pty_chunks[:-65536]
                scan = tail + chunk
                if b'\x1b[6n' in scan:
                    kernel32.WriteFile(in_w, dsr_reply, len(dsr_reply), ctypes.byref(written_n), None)
                tail = scan[-8:]

        t_read = threading.Thread(target=reader, daemon=True)
        t_read.start()

        sessions_dir = codex_home / 'sessions'
        deadline = time.monotonic() + (timeout_ms / 1000.0)
        exited = False
        while time.monotonic() < deadline:
            if kernel32.WaitForSingleObject(pi.hProcess, 150) == WAIT_OBJECT_0:
                exited = True
                break
            state = _rollout_state(sessions_dir)
            if state:
                rollout_hit = state
                time.sleep(0.15)
                break
        if not exited and not rollout_hit:
            timed_out = True

        stop_ev.set()
        if exited:
            code = w.DWORD(0)
            if kernel32.GetExitCodeProcess(pi.hProcess, ctypes.byref(code)):
                exit_code = int(code.value)
        else:
            exit_code = 0 if rollout_hit == 'task_complete' else 124
            if job:
                kernel32.TerminateJobObject(job, 1)
            kernel32.TerminateProcess(pi.hProcess, 1)
            kernel32.WaitForSingleObject(pi.hProcess, 2500)

        kernel32.ClosePseudoConsole(hpc)
        hpc = None
        t_read.join(timeout=1.5)
        kernel32.CloseHandle(in_w)
        in_w = None
        kernel32.CloseHandle(out_r)
        out_r = None

        with pty_lock:
            pty_text = pty_chunks.decode('utf-8', 'replace')[-16384:]
        _write_result(result_file, {
            'stage': 'done',
            'exitCode': exit_code,
            'timedOut': timed_out,
            'rolloutState': rollout_hit,
            'ptyTail': pty_text,
        })
        return 0 if not timed_out else 124
    finally:
        stop_ev.set()
        if job:
            kernel32.TerminateJobObject(job, 1)
            kernel32.CloseHandle(job)
        if pi.hProcess:
            kernel32.TerminateProcess(pi.hProcess, 1)
            kernel32.WaitForSingleObject(pi.hProcess, 1500)
            kernel32.CloseHandle(pi.hProcess)
        if pi.hThread:
            kernel32.CloseHandle(pi.hThread)
        if hpc:
            kernel32.ClosePseudoConsole(hpc)
        if in_w:
            kernel32.CloseHandle(in_w)
        if out_r:
            kernel32.CloseHandle(out_r)
        kernel32.DeleteProcThreadAttributeList(attr_buf)


def main() -> int:
    raw = sys.stdin.buffer.read(65536)
    spec = json.loads(raw.decode('utf-8'))
    return run_conpty(spec)


if __name__ == '__main__':
    raise SystemExit(main())
