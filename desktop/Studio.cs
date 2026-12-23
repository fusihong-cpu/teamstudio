using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Reflection;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
[assembly:AssemblyTitle("团队工作室")]
[assembly:AssemblyCompany("TeamStudio Local")]
[assembly:AssemblyDescription("本机任务、协作与交接")]
[assembly:AssemblyVersion("4.2.12.0")]
[assembly:AssemblyFileVersion("4.2.12.0")]

internal sealed class Studio : Form {
  private WebView2 view;
  private Process service;
  private bool done;
  private RegisteredWaitHandle wake;
  private Label note;
  private readonly string app=AppDomain.CurrentDomain.BaseDirectory;
  private static string home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TeamStudioLocal");
  private static string ResolveNode(){
    string env=Environment.GetEnvironmentVariable("TEAMSTUDIO_NODE");
    if(!string.IsNullOrWhiteSpace(env)&&File.Exists(env))return env;
    string bundled=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"runtime","node.exe");
    if(File.Exists(bundled))return bundled;
    string pathEnv=Environment.GetEnvironmentVariable("PATH")??"";
    foreach(string dir in pathEnv.Split(Path.PathSeparator)){
      string trimmed=dir.Trim().Trim('"');
      if(string.IsNullOrEmpty(trimmed))continue;
      try{string cand=Path.Combine(trimmed,"node.exe");if(File.Exists(cand))return cand;}catch{}
    }
    string pf=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs","node.exe");
    if(File.Exists(pf))return pf;
    return null;
  }
  private static EventWaitHandle activate;
  private static int result;
  private static bool isolated;
  // Hold only the handle for the isolated check's private WebView2 process.
  // Normal desktop sessions keep their original shutdown behavior.
  private static Process testBrowser;
  protected override bool ShowWithoutActivation { get { return isolated; } }
  private static string channel=@"Local\TeamStudio.Local.4";
  [STAThread]
  static int Main(string[] args){
    if(args.Length>0){
      // A single explicit, offline health check of the actual shipping binary.
      // Never open a user profile, accept a path argument or notify the real window.
      if(args.Length!=1||args[0]!="--isolated-check")return 3;
      try{
        string qa=Environment.GetEnvironmentVariable("STUDIO_STORAGE_ROOT");
        if(string.IsNullOrEmpty(qa)||!Regex.IsMatch(Path.GetFileName(qa),@"^ts-win-[\w-]{6,}$")||
          Path.GetDirectoryName(qa)!=Path.GetTempPath().TrimEnd('\\')||Path.GetFullPath(qa)!=qa||
          !Directory.Exists(qa)||(File.GetAttributes(qa)&FileAttributes.ReparsePoint)!=0||
          Directory.GetFileSystemEntries(qa).Length!=0)return 3;
        home=Path.Combine(qa,"TeamStudioLocal");channel+=".QA."+Guid.NewGuid().ToString("N");isolated=true;
        foreach(string key in new[]{"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","WEBVIEW2_BROWSER_EXECUTABLE_FOLDER","WEBVIEW2_USER_DATA_FOLDER"})
          Environment.SetEnvironmentVariable(key,null);
      }catch{return 3;}
    }
    bool first;
    using(Mutex mutex=new Mutex(true,channel+".owner",out first)){
      if(!first){
        try{using(var active=EventWaitHandle.OpenExisting(channel+".front"))active.Set();}catch{}
        return 0;
      }
      using(activate=new EventWaitHandle(false,EventResetMode.AutoReset,channel+".front")){
        Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        using(Studio win=new Studio()){Application.Run(win);}
        if(isolated && testBrowser!=null){
          using(testBrowser){
            if(!testBrowser.WaitForExit(35000)){
              File.WriteAllText(Path.Combine(home,"failure.txt"),"WebView2 未按时释放测试目录");
              result=6;
            }
          }
        }
      }
      mutex.ReleaseMutex();
    }
    return result;
  }
  Studio(){
    Text="团队工作室";BackColor=Color.FromArgb(251,250,246);
    Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    StartPosition=FormStartPosition.CenterScreen;AutoScaleMode=AutoScaleMode.Dpi;
    var area=Screen.PrimaryScreen.WorkingArea;
    float scale;
    using(var g=CreateGraphics())scale=g.DpiX/96f;
    Size=new Size(Math.Min((int)(1410*scale),area.Width-36),Math.Min((int)(965*scale),area.Height-36));
    MinimumSize=new Size(650,500);
    if(isolated){ShowInTaskbar=false;StartPosition=FormStartPosition.Manual;Location=new Point(-21000,-21000);}
    note=new Label{Dock=DockStyle.Fill,Text="正在打开团队工作室…",TextAlign=ContentAlignment.MiddleCenter,ForeColor=Color.FromArgb(22,93,80),Font=new Font("Microsoft YaHei UI",12)};
    Controls.Add(note);
    Shown+=async delegate{
      wake=ThreadPool.RegisterWaitForSingleObject(activate,delegate(object sender,bool timed){
       if(!done&&IsHandleCreated)try{BeginInvoke((Action)delegate{if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;Activate();});}catch(InvalidOperationException){}
      },null,-1,false);
      await Start();
    };
    FormClosed+=delegate{
      done=true;if(wake!=null)wake.Unregister(null);
      if(service!=null){
        try{service.StandardInput.Close();}catch{}
        service.Dispose();
      }
    };
  }
  private void Fail(string phase){
    if(done)return;
    result=2;
    note.Text="团队工作室未能完成"+phase+"。\r\n请先检查本机 Node.js、WebView2 和安装文件。正在执行的任务请从原记录核对。";
    note.BringToFront();
    if(isolated){
      try{File.WriteAllText(Path.Combine(home,"failure.txt"),phase);}catch{}
      Close();
    }
  }
  private async Task Start(){
    string phase="启动";
    try{
      var server=Path.Combine(app,"server","local.js");
      var node=ResolveNode();
      if(string.IsNullOrEmpty(node)||!File.Exists(node)||!File.Exists(server))throw new FileNotFoundException();
      var psi=new ProcessStartInfo(node,"\""+server+"\"");
      psi.WorkingDirectory=app;psi.UseShellExecute=false;psi.CreateNoWindow=true;
      psi.RedirectStandardInput=true;psi.RedirectStandardOutput=true;psi.RedirectStandardError=true;
      foreach(string key in new[]{"NODE_OPTIONS","NODE_PATH","STUDIO_STORAGE_ROOT","STUDIO_TEST_NO_OPEN","WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","WEBVIEW2_BROWSER_EXECUTABLE_FOLDER","WEBVIEW2_USER_DATA_FOLDER"})psi.EnvironmentVariables.Remove(key);
      psi.EnvironmentVariables["TEAMSTUDIO_DESKTOP"]="1";
      psi.EnvironmentVariables["TEAMSTUDIO_QUOTA"]="win18";
      psi.EnvironmentVariables["APPDATA"]=Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
      if(isolated)foreach(string key in new[]{"STUDIO_STORAGE_ROOT","USERPROFILE","LOCALAPPDATA","APPDATA","HOME"})
        psi.EnvironmentVariables[key]=Path.GetDirectoryName(home);
      Directory.CreateDirectory(home);
      service=Process.Start(psi);
      service.ErrorDataReceived+=delegate{};service.BeginErrorReadLine();
      phase="本机服务连接";
      var line=service.StandardOutput.ReadLineAsync();
      if(await Task.WhenAny(line,Task.Delay(18000))!=line)throw new TimeoutException();
      string endpoint=await line;
      if(done)return;
      if(endpoint==null||!Regex.IsMatch(endpoint,@"^http://127\.0\.0\.1:[1-9][0-9]{1,4}/studio/[a-f0-9]{64}$"))throw new InvalidDataException();
      if(!isolated)QuotaIdentity.Attach(service);
      phase="界面初始化";
      view=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor};
      Controls.Add(view);
      var environment=await CoreWebView2Environment.CreateAsync(null,Path.Combine(home,"WebView"),new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-features=msEdgeSidebarV2"));
      if(done)return;
      await view.EnsureCoreWebView2Async(environment);
      if(done)return;
      var web=view.CoreWebView2;
      if(isolated){
        testBrowser=Process.GetProcessById(checked((int)web.BrowserProcessId));
        // Acquire the handle now, before disposal and possible PID reuse.
        if(testBrowser.Handle==IntPtr.Zero)throw new InvalidOperationException();
      }
      var options=web.Settings;
      options.AreDevToolsEnabled=false;options.AreDefaultContextMenusEnabled=false;
      options.AreHostObjectsAllowed=false;options.IsWebMessageEnabled=false;
      options.IsStatusBarEnabled=false;options.IsZoomControlEnabled=true;
      options.IsGeneralAutofillEnabled=false;options.IsPasswordAutosaveEnabled=false;
      web.NavigationStarting+=(s,a)=>{if(a.Uri!=endpoint)a.Cancel=true;};
      web.NewWindowRequested+=(s,a)=>{a.Handled=true;};
      web.PermissionRequested+=(s,a)=>{a.State=CoreWebView2PermissionState.Deny;};
      web.ProcessFailed+=(s,a)=>{if(!done&&a.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited)Fail("窗口连接");};
      web.NavigationCompleted+=async (s,a)=>{
       try{
        if(!a.IsSuccess){Fail("本地面板加载");return;}
        if(done)return;
        view.BringToFront();
        if(!isolated){view.Focus();return;}
        for(int i=0;i<80;i++){
          string ready=await web.ExecuteScriptAsync("Boolean(document.querySelector('#desk:not([hidden]) .ds-welcome'))");
          if(ready=="true"){
            await Task.Delay(250);
            using(var file=File.Create(Path.Combine(home,"native.png")))await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
            string slash=await web.ExecuteScriptAsync(@"(()=>{
              const get=s=>document.querySelector(s);
              get('.ds-nav[data-desk=workflow]').click();
              const g=get('#workflowGoal'), menu=get('#wfModes');
              if(!g || !menu || get('#workflow').hidden || get('.ds-top [data-do=dispatch]').getClientRects().length)return false;
              g.value='/';g.dispatchEvent(new InputEvent('input',{data:'/',inputType:'insertText',bubbles:true}));
              if(menu.hidden || menu.children.length!==4)return false;
              g.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
              return g.getAttribute('aria-activedescendant')==='wfOpt-sequence';
            })()");
            if(slash!="true"){Fail("工作流推进方式");return;}
            await Task.Delay(180);
            using(var file=File.Create(Path.Combine(home,"slash.png")))await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
            string workflow=await web.ExecuteScriptAsync(@"(()=>{
              const get=s=>document.querySelector(s),g=get('#workflowGoal');
              g.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
              if(!get('#wfMode').textContent.includes('顺序接力')||g.value||!get('#wfPreview').hidden)return false;
              get('#wfCode').click();
              if(!get('#wfSummary').textContent.includes('并行协作')||!get('[data-step=write2]'))return false;
              get('#wfVideo').click();get('[data-step=shots]').click();
              return !get('#wfPreview').hidden&&!get('#wfDemo').hidden &&
                get('#wfAgent').value==='flow_video'&&get('[data-step=music]').textContent.includes('Flow Music');
            })()");
            if(workflow!="true"){Fail("工作流样例");return;}
            await Task.Delay(200);
            using(var file=File.Create(Path.Combine(home,"workflow.png")))await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
            await web.ExecuteScriptAsync("document.querySelector('.ds-nav[data-desk=home]').click()");
            string test=await web.ExecuteScriptAsync("document.querySelector('[data-desk=editor]').click();document.querySelector('#root:not([hidden]) .summary')!==null");
            if(test!="true"){Fail("编排入口");return;}
            await Task.Delay(200);
            using(var file=File.Create(Path.Combine(home,"editor.png")))await web.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png,file);
            File.WriteAllText(Path.Combine(home,"native.txt"),web.Environment.BrowserVersionString);
            Close();return;
          }
          await Task.Delay(100);
        }
        Fail("运行台自检");
       }catch{Fail("界面显示");}
      };
      phase="面板加载";web.Navigate(endpoint);
    }catch{Fail(phase);}
  }
}
