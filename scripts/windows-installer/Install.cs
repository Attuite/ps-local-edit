using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("局部改图安装程序")]
[assembly: AssemblyProduct("局部改图")]
[assembly: AssemblyCompany("Attuite")]

internal static class Installer
{
    private const string PluginId = "com.local.lk888.psedit";
    private const string Title = "局部改图安装程序";
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };

    [STAThread]
    private static int Main()
    {
        try
        {
            using (var gate = new System.Threading.Mutex(false, @"Local\PSLocalEditInstaller"))
            {
                if (!gate.WaitOne(0)) throw new InvalidOperationException("安装程序正在运行，请稍后再试。");
                try
                {
                    MessageBox.Show(Install(), Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                }
                finally { gate.ReleaseMutex(); }
            }
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show("安装未完成。\n\n" + error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string Install()
    {
        using (var package = Assembly.GetExecutingAssembly().GetManifestResourceStream("Plugin.ccx"))
        using (var hash = SHA256.Create())
        {
            if (package == null || !String.Equals(BitConverter.ToString(hash.ComputeHash(package)).Replace("-", ""), BuildInfo.PackageSha256, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("安装包校验失败，请重新获取安装程序。");
            package.Position = 0;
            using (var archive = new ZipArchive(package, ZipArchiveMode.Read))
                return Register(archive);
        }
    }

    private static string Register(ZipArchive archive)
    {
        Dictionary<string, object> manifest;
        using (var reader = new StreamReader(archive.GetEntry("manifest.json").Open()))
            manifest = Json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
        var host = (Dictionary<string, object>)manifest["host"];
        var version = Version.Parse((string)manifest["version"]);
        string minimum = (string)host["minVersion"];
        if (!String.Equals((string)manifest["id"], PluginId) || !String.Equals((string)host["app"], "PS") || version.ToString(3) != BuildInfo.PluginVersion)
            throw new InvalidDataException("安装包与预期的 Photoshop 插件版本不一致。");

        string uxp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Adobe", "UXP");
        string registry = Path.Combine(uxp, "PluginsInfo", "v1", "PS.json");
        byte[] original = File.Exists(registry) ? File.ReadAllBytes(registry) : null;
        var registration = new Dictionary<string, object>();
        IList plugins = new List<object>();
        if (original != null)
        {
            using (var reader = new StreamReader(new MemoryStream(original)))
                registration = Json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            plugins = (IList)registration["plugins"];
        }

        var records = plugins.Cast<object>().ToList();
        var record = records.OfType<Dictionary<string, object>>().SingleOrDefault(item => Field(item, "pluginId") == PluginId);
        if (record != null && Version.Parse(Field(record, "versionString")) > version)
            return "电脑上已经装有更新版本的局部改图。";

        string folder = PluginId + "_" + BuildInfo.PluginVersion;
        string relative = @"$localPlugins\External\" + folder;
        string external = Path.Combine(uxp, "Plugins", "External");
        InstallFiles(archive, external, folder);

        if (record == null || Field(record, "versionString") != BuildInfo.PluginVersion || Field(record, "path") != relative || Field(record, "status") != "enabled")
        {
            if (record == null)
            {
                record = new Dictionary<string, object>();
                records.Add(record);
            }
            record["pluginId"] = PluginId;
            record["name"] = manifest["name"];
            record["versionString"] = BuildInfo.PluginVersion;
            record["hostMinVersion"] = minimum;
            record["status"] = "enabled";
            record["type"] = "uxp";
            record["path"] = relative;
            registration["plugins"] = records;
            SaveRegistration(registry, original, registration);
        }

        return "局部改图 " + BuildInfo.PluginVersion + " 安装完成。\n\n" +
            "打开 Photoshop（如已打开，请保存文档并重启）。在「增效工具 → 局部改图」打开插件。首次使用时，在设置里填写 API Key。\n\n" +
            "需要 Photoshop " + minimum + " 或更新版本。";
    }

    private static string Field(Dictionary<string, object> record, string name)
    {
        object value;
        return record.TryGetValue(name, out value) ? value as string : null;
    }

    private static void InstallFiles(ZipArchive archive, string external, string folder)
    {
        external = Path.GetFullPath(external);
        string destination = Path.Combine(external, folder);
        bool present = Directory.Exists(destination);
        string stage = Path.Combine(external, ".ps-local-edit-" + Guid.NewGuid().ToString("N"));
        string root = present ? destination : stage;
        try
        {
            foreach (var entry in archive.Entries.Where(item => item.Name.Length > 0))
            {
                string path = Path.GetFullPath(Path.Combine(root, entry.FullName));
                if (entry.FullName.Contains(":") || !path.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("安装包包含无效文件路径。");
                if (present)
                {
                    using (var original = entry.Open())
                    using (var copy = new MemoryStream())
                    {
                        original.CopyTo(copy);
                        if (!File.Exists(path) || !copy.ToArray().SequenceEqual(File.ReadAllBytes(path)))
                            throw new IOException("已存在同版本的不同插件文件，安装程序保留了这些文件。");
                    }
                }
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    using (var from = entry.Open())
                    using (var to = new FileStream(path, FileMode.CreateNew, FileAccess.Write)) from.CopyTo(to);
                }
            }

            if (!present) Directory.Move(stage, destination);
        }
        finally
        {
            if (Directory.Exists(stage) && Path.GetDirectoryName(Path.GetFullPath(stage)) == external)
                Directory.Delete(stage, true);
        }
    }

    private static void SaveRegistration(string path, byte[] original, Dictionary<string, object> registration)
    {
        string directory = Path.GetDirectoryName(path);
        Directory.CreateDirectory(directory);
        string pending = Path.Combine(directory, ".PSLocalEdit-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            File.WriteAllText(pending, Json.Serialize(registration), new UTF8Encoding(false));
            if (original == null) File.Move(pending, path);
            else
            {
                if (!original.SequenceEqual(File.ReadAllBytes(path)))
                    throw new IOException("Photoshop 插件登记刚刚发生变化，请重新运行安装程序。");
                string backups = Path.Combine(directory, "PSLocalEdit-backups");
                Directory.CreateDirectory(backups);
                string snapshot = Path.Combine(backups, "PS-" + Guid.NewGuid().ToString("N") + ".json");
                File.Replace(pending, path, snapshot);
            }
        }
        finally { if (File.Exists(pending)) File.Delete(pending); }
    }
}
