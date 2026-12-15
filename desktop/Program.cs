using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace DropzoneLite;

internal static class Program
{
    public const string SiteUrl = "https://3001-agrhiwyhp6xjngan63qibk745m.instabox.tech/";

    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm());
    }
}

internal sealed class MainForm : Form
{
    private readonly WebView2 browser = new WebView2();

    public MainForm()
    {
        Text = "Dropzone Lite";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        WindowState = FormWindowState.Maximized;
        MinimumSize = new Size(800, 600);
        BackColor = Color.FromArgb(11, 15, 22);

        browser.Dock = DockStyle.Fill;
        browser.DefaultBackgroundColor = Color.FromArgb(11, 15, 22);
        browser.AllowExternalDrop = true;
        Controls.Add(browser);

        Load += MainForm_Load;
    }

    private async void MainForm_Load(object? sender, EventArgs e)
    {
        await StartBrowserAsync();
    }

    private async Task StartBrowserAsync()
    {
        try
        {
            string userData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DropzoneLite",
                "WebView2");

            Directory.CreateDirectory(userData);

            CoreWebView2Environment environment =
                await CoreWebView2Environment.CreateAsync(null, userData);

            await browser.EnsureCoreWebView2Async(environment);
            browser.CoreWebView2.Navigate(Program.SiteUrl);
        }
        catch (Exception)
        {
            OpenInDefaultBrowser();
            Close();
        }
    }

    private static void OpenInDefaultBrowser()
    {
        Process.Start(new ProcessStartInfo(Program.SiteUrl)
        {
            UseShellExecute = true
        });
    }
}
