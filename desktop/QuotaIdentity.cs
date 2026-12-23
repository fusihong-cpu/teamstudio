using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

// A narrow parent-child channel. The native host checks the approved Win18
// image, same Windows logon and session. No browser IPC, account inventory,
// process writes or model calls. Never forward identities into the renderer.
internal static class QuotaIdentity {
  private const string Product="QuotaView.Native";
  private const uint QueryLimited=0x1000,QueryUser=0x0008;
  private static string ConfiguredSha256(){
    string env=(Environment.GetEnvironmentVariable("TEAMSTUDIO_QUOTAVIEW_SHA256")??"").Trim().ToUpperInvariant();
    return Regex.IsMatch(env,@"^[0-9A-F]{64}$")?env:null;
  }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr process,out long created,out long ended,out long kernel,out long user);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process,uint flags,StringBuilder name,ref int size);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token,int infoClass,IntPtr data,int size,out int needed);
  private static bool SameUser(IntPtr process){
    IntPtr handle;
    if(!OpenProcessToken(process,QueryUser,out handle))return false;
    try{
      int needed;
      GetTokenInformation(handle,1,IntPtr.Zero,0,out needed); // TokenUser only
      if(needed<IntPtr.Size||needed>2048)return false;
      IntPtr buffer=Marshal.AllocHGlobal(needed);
      try{
        if(!GetTokenInformation(handle,1,buffer,needed,out needed))return false;
        var identity=new SecurityIdentifier(Marshal.ReadIntPtr(buffer));
        using(var self=WindowsIdentity.GetCurrent())return identity.Equals(self.User);
      }finally{Marshal.FreeHGlobal(buffer);}
    }finally{CloseHandle(handle);}
  }
  private static bool ValidImage(IntPtr handle){
    string expected=ConfiguredSha256();
    if(string.IsNullOrEmpty(expected))return false;
    int len=32768;var leaf=new StringBuilder(len);
    if(!QueryFullProcessImageName(handle,0,leaf,ref len))return false;
    string file=leaf.ToString();
    if(!Regex.IsMatch(file,@"^[a-zA-Z]:\\")||!String.Equals(Path.GetFileName(file),Product+".exe",StringComparison.OrdinalIgnoreCase)
       ||(File.GetAttributes(file)&FileAttributes.ReparsePoint)!=0)return false;
    using(var stream=new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete)){
      if(stream.Length<1024||stream.Length>1024*1024)return false;
      using(var hash=SHA256.Create()){
        if(BitConverter.ToString(hash.ComputeHash(stream)).Replace("-","")!=expected)return false;
      }
    }
    var info=FileVersionInfo.GetVersionInfo(file);
    return info.ProductName==Product;
  }
  internal static string Inspect(){
    try{
      int session;
      using(var self=Process.GetCurrentProcess())session=self.SessionId;
      var matches=Process.GetProcessesByName(Product);
      string reply="OFF";
      try{
        foreach(var proc in matches){
          if(proc.SessionId!=session)continue;
          if(reply!="OFF")return "UNKNOWN";
          IntPtr handle=OpenProcess(QueryLimited,false,proc.Id);
          if(handle==IntPtr.Zero)return "UNKNOWN";
          try{
            long created,ended,kernel,user;uint code;
            if(!SameUser(handle)||!ValidImage(handle)||!GetProcessTimes(handle,out created,out ended,out kernel,out user)||
                created<=116444736000000000L||!GetExitCodeProcess(handle,out code)||code!=259)return "UNKNOWN";
            reply=proc.Id.ToString(CultureInfo.InvariantCulture)+" "+((created-116444736000000000L)/10000L).ToString(CultureInfo.InvariantCulture);
          }finally{CloseHandle(handle);}
        }
        return reply;
      }finally{foreach(var proc in matches)proc.Dispose();}
    }catch{return "UNKNOWN";}
  }
  internal static void Attach(Process service){
    Task.Run(delegate{
      try{
        string line;
        while((line=service.StandardOutput.ReadLine())!=null){
          if(!Regex.IsMatch(line,@"\AQV1 [a-f0-9]{32}\z"))continue;
          service.StandardInput.WriteLine(line+" "+Inspect());
          service.StandardInput.Flush();
        }
      }catch{/* window closed: missing proof means unavailable */}
    });
  }
}
