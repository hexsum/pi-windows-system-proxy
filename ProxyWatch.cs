using System;
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

internal static class ProxyWatch
{
    private const string SettingsPath = @"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
    private const string TestKeyPrefix = @"Software\PiWindowsSystemProxyTests\";
    private const uint Synchronize = 0x00100000;
    private const int KeyQueryValue = 0x0001;
    private const int KeyNotify = 0x0010;
    private const int ErrorFileNotFound = 2;
    private const int ErrorMoreData = 234;
    private const uint WaitObject0 = 0;
    private const uint WaitFailed = 0xffffffff;
    private const uint Infinite = 0xffffffff;
    private const uint RegDword = 4;
    private const uint RegBinary = 3;
    private const uint RegSz = 1;
    private const uint RegExpandSz = 2;

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RegOpenKeyExW(IntPtr key, string subKey, uint options, int access, out IntPtr result);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    private static extern int RegCloseKey(IntPtr key);

    [DllImport("advapi32.dll", ExactSpelling = true)]
    private static extern int RegNotifyChangeKeyValue(IntPtr key, [MarshalAs(UnmanagedType.Bool)] bool subtree,
        uint filter, IntPtr eventHandle, [MarshalAs(UnmanagedType.Bool)] bool asynchronous);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int RegQueryValueExW(IntPtr key, string valueName, IntPtr reserved,
        out uint type, [Out] byte[] data, ref uint size);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    private static extern IntPtr OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
    private static extern IntPtr CreateEventW(IntPtr attributes, [MarshalAs(UnmanagedType.Bool)] bool manualReset,
        [MarshalAs(UnmanagedType.Bool)] bool initialState, string name);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles,
        [MarshalAs(UnmanagedType.Bool)] bool waitAll, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    private static void CheckRegistry(int result, string operation)
    {
        if (result != 0)
            throw new Win32Exception(result, operation);
    }

    private static byte[] ReadValue(IntPtr key, string name, out uint type)
    {
        uint size = 0;
        int result = RegQueryValueExW(key, name, IntPtr.Zero, out type, null, ref size);
        if (result == ErrorFileNotFound)
            return null;
        if (result != 0 && result != ErrorMoreData)
            CheckRegistry(result, "Read registry value " + name);

        // Retry only if a concurrent writer changes the value's size during this read.
        for (;;)
        {
            if (size > 16 * 1024 * 1024)
                throw new InvalidOperationException("Registry value is too large: " + name);
            byte[] data = new byte[(int)size];
            uint actual = size;
            result = RegQueryValueExW(key, name, IntPtr.Zero, out type, data, ref actual);
            if (result == ErrorFileNotFound)
                return null;
            if (result == ErrorMoreData)
            {
                size = actual > size ? actual : checked(size + 256);
                continue;
            }
            CheckRegistry(result, "Read registry value " + name);
            if (actual != data.Length)
                Array.Resize(ref data, checked((int)actual));
            return data;
        }
    }

    private static string ReadString(IntPtr key, string name)
    {
        uint type;
        byte[] data = ReadValue(key, name, out type);
        if (data == null || (type != RegSz && type != RegExpandSz))
            return String.Empty;
        // Do not expand environment variables or discard a stored PAC URL.
        string value = Encoding.Unicode.GetString(data, 0, data.Length & ~1);
        return value.TrimEnd('\0');
    }

    private static uint ReadUInt32(byte[] data, int offset)
    {
        return (uint)data[offset] | ((uint)data[offset + 1] << 8)
            | ((uint)data[offset + 2] << 16) | ((uint)data[offset + 3] << 24);
    }

    private static string Quote(string value)
    {
        StringBuilder json = new StringBuilder("\"");
        foreach (char ch in value)
        {
            if (ch == '"' || ch == '\\')
                json.Append('\\').Append(ch);
            else if (ch < 0x20 || ch >= 0x7f)
                json.Append("\\u").Append(((int)ch).ToString("x4", CultureInfo.InvariantCulture));
            else
                json.Append(ch);
        }
        return json.Append('"').ToString();
    }

    private static string ReadSnapshot(IntPtr settings)
    {
        uint type;
        byte[] enabled = ReadValue(settings, "ProxyEnable", out type);
        bool proxyEnable = type == RegDword && enabled != null && enabled.Length == 4
            && ReadUInt32(enabled, 0) != 0;
        string server = ReadString(settings, "ProxyServer");
        string bypass = ReadString(settings, "ProxyOverride");
        string pac = ReadString(settings, "AutoConfigURL");
        uint? flags = null;
        IntPtr connections;
        int result = RegOpenKeyExW(settings, "Connections", 0, KeyQueryValue, out connections);
        if (result != ErrorFileNotFound)
        {
            CheckRegistry(result, "Open Connections registry key");
            try
            {
                byte[] data = ReadValue(connections, "DefaultConnectionSettings", out type);
                if (type == RegBinary && data != null && data.Length >= 12)
                    flags = ReadUInt32(data, 8);
            }
            finally
            {
                RegCloseKey(connections);
            }
        }
        // Connection flags: 0x4 = PAC, 0x8 = WPAD. PAC effectiveness is left to Node.
        bool autoDetect = flags.HasValue && (flags.Value & 0x8) != 0;
        return "{\"proxyEnable\":" + (proxyEnable ? "true" : "false")
            + ",\"proxyServer\":" + Quote(server)
            + ",\"proxyOverride\":" + Quote(bypass)
            + ",\"autoConfigUrl\":" + Quote(pac)
            + ",\"autoDetect\":" + (autoDetect ? "true" : "false")
            + ",\"connectionFlags\":" + (flags.HasValue
                ? flags.Value.ToString(CultureInfo.InvariantCulture) : "null") + "}";
    }

    private static string SelectSettingsPath(string[] args)
    {
        if (args.Length == 1)
            return SettingsPath;
        if (!String.Equals(args[1], "--test-key", StringComparison.Ordinal))
            throw new ArgumentException("Expected --test-key.");
        string path = args[2];
        if (!path.StartsWith(TestKeyPrefix, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Test key must be under " + TestKeyPrefix);
        string id = path.Substring(TestKeyPrefix.Length);
        // One nonempty leaf only: no separators, dots, whitespace or alternate roots.
        if (id.Length == 0 || id.Length > 128)
            throw new ArgumentException("Test key ID must contain 1 to 128 safe ASCII characters.");
        foreach (char ch in id)
        {
            if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
                || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_'))
                throw new ArgumentException("Test key ID permits only ASCII letters, digits, '-' and '_'.");
        }
        return path;
    }

    private static int Main(string[] args)
    {
        IntPtr parent = IntPtr.Zero;
        IntPtr changed = IntPtr.Zero;
        IntPtr settings = IntPtr.Zero;
        try
        {
            uint parentId;
            if ((args.Length != 1 && args.Length != 3) || !UInt32.TryParse(args[0], NumberStyles.None,
                CultureInfo.InvariantCulture, out parentId) || parentId == 0)
                throw new ArgumentException("Usage: ProxyWatch.exe <parent-pid> [--test-key Software\\PiWindowsSystemProxyTests\\<id>]");
            string settingsPath = SelectSettingsPath(args);

            parent = OpenProcess(Synchronize, false, parentId);
            if (parent == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Open parent process");
            changed = CreateEventW(IntPtr.Zero, false, false, null);
            if (changed == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Create registry event");
            CheckRegistry(RegOpenKeyExW(new IntPtr(unchecked((int)0x80000001)), settingsPath,
                0, KeyQueryValue | KeyNotify, out settings), "Open settings registry key");

            Console.OutputEncoding = new UTF8Encoding(false);
            IntPtr[] handles = new IntPtr[] { parent, changed };
            string previous = null;
            for (;;)
            {
                // Arm BEFORE reading, including startup. The auto-reset event retains a
                // change during the read. Registration stays on this same live thread.
                // NAME tracks Connections creation/deletion; LAST_SET tracks value edits.
                CheckRegistry(RegNotifyChangeKeyValue(settings, true, 0x1 | 0x4, changed, true),
                    "Register registry notification");
                string snapshot = ReadSnapshot(settings);
                if (!String.Equals(previous, snapshot, StringComparison.Ordinal))
                {
                    Console.WriteLine(snapshot);
                    Console.Out.Flush();
                    previous = snapshot;
                }
                // Parent first: simultaneous signals prioritize termination.
                uint wait = WaitForMultipleObjects(2, handles, false, Infinite);
                if (wait == WaitObject0)
                    return 0;
                if (wait == WaitObject0 + 1)
                    continue;
                if (wait == WaitFailed)
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Wait for parent or registry");
                throw new InvalidOperationException("Unexpected wait result: " + wait);
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("ProxyWatch: " + error.Message);
            return 1;
        }
        finally
        {
            // Closing the registry key cancels notifications before the event is closed.
            if (settings != IntPtr.Zero) RegCloseKey(settings);
            if (changed != IntPtr.Zero) CloseHandle(changed);
            if (parent != IntPtr.Zero) CloseHandle(parent);
        }
    }
}
