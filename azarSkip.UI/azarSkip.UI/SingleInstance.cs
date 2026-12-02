using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;

namespace azarSkip.UI;

internal sealed class SingleInstance : IDisposable
{
    private readonly string _pipeName;
    private readonly Mutex _mutex;
    private readonly CancellationTokenSource _shutdown = new();
    private bool _ownsMutex;
    private Task? _listener;

    public SingleInstance(bool updateHost = false)
    {
        using var identity = WindowsIdentity.GetCurrent();
        using var process = Process.GetCurrentProcess();
        var scope = updateHost ? "Update" : "Main";
        _pipeName = $"AzarRemote.{scope}.{identity.User!.Value}.{process.SessionId}";
        _mutex = new Mutex(false, @"Local\" + _pipeName);
    }

    public bool TryAcquire()
    {
        try { _ownsMutex = _mutex.WaitOne(0); }
        catch (AbandonedMutexException) { _ownsMutex = true; }
        return _ownsMutex;
    }

    public bool Redirect()
    {
        try
        {
            using var pipe = new NamedPipeClientStream(".", _pipeName, PipeDirection.Out,
                PipeOptions.CurrentUserOnly);
            pipe.Connect(10_000);
            if (GetNamedPipeServerProcessId(pipe.SafePipeHandle, out uint processId))
                AllowSetForegroundWindow(processId);
            pipe.WriteByte(1);
            return true;
        }
        catch (Exception ex) when (ex is IOException or TimeoutException or UnauthorizedAccessException)
        {
            Debug.WriteLine(ex);
            return false;
        }
    }

    public void Listen(Dispatcher dispatcher, Action activate)
    {
        _listener = ListenAsync(dispatcher, activate, _shutdown.Token);
    }

    private async Task ListenAsync(Dispatcher dispatcher, Action activate, CancellationToken stopping)
    {
        try
        {
            while (!stopping.IsCancellationRequested)
            {
                using var pipe = new NamedPipeServerStream(_pipeName, PipeDirection.In, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await pipe.WaitForConnectionAsync(stopping).ConfigureAwait(false);

                using var request = CancellationTokenSource.CreateLinkedTokenSource(stopping);
                request.CancelAfter(TimeSpan.FromSeconds(2));
                var signal = new byte[1];
                try
                {
                    if (await pipe.ReadAsync(signal.AsMemory(), request.Token).ConfigureAwait(false) == 1 &&
                        signal[0] == 1 && !dispatcher.HasShutdownStarted)
                        dispatcher.BeginInvoke(activate);
                }
                catch (OperationCanceledException) when (!stopping.IsCancellationRequested) { }
                catch (IOException ex) { Debug.WriteLine(ex); }
            }
        }
        catch (OperationCanceledException) when (stopping.IsCancellationRequested) { }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            Debug.WriteLine(ex);
        }
    }

    public static void Activate(Window window)
    {
        if (!window.IsLoaded) return;
        if (!window.IsVisible) window.Show();

        var handle = new WindowInteropHelper(window).Handle;
        if (IsIconic(handle)) ShowWindow(handle, 9); // SW_RESTORE

        // Keep an open modal dialog in front of its owner.
        var target = window.OwnedWindows.OfType<Window>()
            .LastOrDefault(owned => owned.IsVisible && owned.IsEnabled) ?? window;
        handle = new WindowInteropHelper(target).Handle;
        if (IsIconic(handle)) ShowWindow(handle, 9);
        target.Activate();
        if (GetForegroundWindow() != handle && !SetForegroundWindow(handle))
            FlashWindow(handle, true);
    }

    public void Dispose()
    {
        _shutdown.Cancel();
        _listener?.GetAwaiter().GetResult();
        _shutdown.Dispose();
        if (_ownsMutex) _mutex.ReleaseMutex();
        _mutex.Dispose();
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeServerProcessId(
        Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint serverProcessId);

    [DllImport("user32.dll")]
    private static extern bool AllowSetForegroundWindow(uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool FlashWindow(IntPtr window, bool invert);
}
