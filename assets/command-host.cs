using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

// 宿主独占 Job 句柄；即使 Node 或宿主被强制结束，系统也会终止整棵命令进程树。
internal static class CommandHost {
    private static readonly object OutputLock = new object();
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 64 * 1024 * 1024 };
    private static int canceled;
    private static bool completed;
    private sealed class Request {
        public string executable { get; set; }
        public string arguments { get; set; }
        public string cwd { get; set; }
        public int parentPid { get; set; }
        public int timeoutSec { get; set; }
    }
    [StructLayout(LayoutKind.Sequential)] private struct Security { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] private struct Startup {
        public int Size; public string Reserved, Desktop, Title; public uint X,Y,Width,Height,CharsX,CharsY,Fill,Flags;
        public short Show,ReservedSize; public IntPtr ReservedPointer,Input,Output,Error;
    }
    [StructLayout(LayoutKind.Sequential)] private struct StartupEx { public Startup Startup; public IntPtr Attributes; }
    [StructLayout(LayoutKind.Sequential)] private struct ProcessInfo { public IntPtr Process,Thread; public uint ProcessId,ThreadId; }
    [StructLayout(LayoutKind.Sequential)] private struct BasicLimit {
        public long ProcessTime,JobTime; public uint Flags; public UIntPtr Minimum,Maximum; public uint ActiveLimit;
        public UIntPtr Affinity; public uint Priority,Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] private struct IoCounters { public ulong ReadOps,WriteOps,OtherOps,ReadBytes,WriteBytes,OtherBytes; }
    [StructLayout(LayoutKind.Sequential)] private struct ExtendedLimit { public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
    [StructLayout(LayoutKind.Sequential)] private struct Accounting {
        public long User,Kernel,PeriodUser,PeriodKernel; public uint Faults,Total,Active,Terminated;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimit value,uint length);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting value,uint length,IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateJobObject(IntPtr job,uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref Security attributes,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern IntPtr CreateFile(string name,uint access,uint share,ref Security attributes,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref IntPtr size);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool CreateProcess(string application,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,bool inherit,uint flags,IntPtr environment,string cwd,ref StartupEx startup,out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr OpenProcess(uint access,bool inherit,int pid);
    [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    private static void Require(bool result) { if (!result) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    private static void Close(ref IntPtr handle) { if (handle != IntPtr.Zero && handle != new IntPtr(-1)) CloseHandle(handle); handle=IntPtr.Zero; }
    private static void Send(object value) {
        lock(OutputLock) { try { Console.WriteLine(Json.Serialize(value)); Console.Out.Flush(); } catch (IOException) { Interlocked.Exchange(ref canceled,1); } }
    }
    private static Thread Forward(IntPtr handle,string stream) {
        var thread=new Thread(() => {
            try {
                using(var input=new FileStream(new SafeFileHandle(handle,true),FileAccess.Read,8192,false)) {
                    var buffer=new byte[8192]; int count;
                    while((count=input.Read(buffer,0,buffer.Length))>0) Send(new { type=stream, data=Convert.ToBase64String(buffer,0,count) });
                }
            } catch(Exception error) { if(!completed) { Send(new {type="error",message=error.Message}); Interlocked.Exchange(ref canceled,1); } }
        });
        thread.IsBackground=true; thread.Start(); return thread;
    }
    private static int Main() {
        Console.InputEncoding=new UTF8Encoding(false); Console.OutputEncoding=new UTF8Encoding(false);
        IntPtr job=IntPtr.Zero,parent=IntPtr.Zero,outRead=IntPtr.Zero,outWrite=IntPtr.Zero,errRead=IntPtr.Zero,errWrite=IntPtr.Zero,input=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero;
        ProcessInfo child=new ProcessInfo(); bool assigned=false;
        try {
            var line=Console.ReadLine(); if(line==null) return 1;
            var request=Json.Deserialize<Request>(line);
            if(request==null || String.IsNullOrEmpty(request.executable) || request.parentPid<=0) throw new Exception("无效的命令请求");
            parent=OpenProcess(0x00100000,false,request.parentPid); Require(parent!=IntPtr.Zero);
            if(WaitForSingleObject(parent,0)!=258) throw new Exception("主进程已经结束");
            job=CreateJobObject(IntPtr.Zero,null); Require(job!=IntPtr.Zero);
            var limit=new ExtendedLimit(); limit.Basic.Flags=0x2000; // KILL_ON_JOB_CLOSE，禁止 breakaway。
            Require(SetInformationJobObject(job,9,ref limit,(uint)Marshal.SizeOf(typeof(ExtendedLimit))));
            var security=new Security { Length=Marshal.SizeOf(typeof(Security)), Inherit=true };
            Require(CreatePipe(out outRead,out outWrite,ref security,0)); Require(SetHandleInformation(outRead,1,0));
            Require(CreatePipe(out errRead,out errWrite,ref security,0)); Require(SetHandleInformation(errRead,1,0));
            input=CreateFile("NUL",0x80000000,3,ref security,3,0,IntPtr.Zero); Require(input!=new IntPtr(-1));
            IntPtr size=IntPtr.Zero; InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
            attributes=Marshal.AllocHGlobal(size); Require(InitializeProcThreadAttributeList(attributes,1,0,ref size));
            handles=Marshal.AllocHGlobal(IntPtr.Size*3); Marshal.WriteIntPtr(handles,0,input); Marshal.WriteIntPtr(handles,IntPtr.Size,outWrite); Marshal.WriteIntPtr(handles,IntPtr.Size*2,errWrite);
            // 只继承命令的三个流，避免后代持有 Node→宿主的管道而掩盖父进程退出。
            Require(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero));
            var startup=new StartupEx(); startup.Startup.Size=Marshal.SizeOf(typeof(StartupEx)); startup.Startup.Flags=0x100;
            startup.Startup.Input=input; startup.Startup.Output=outWrite; startup.Startup.Error=errWrite; startup.Attributes=attributes;
            var command=new StringBuilder("\""+request.executable+"\" "+request.arguments);
            Require(CreateProcess(request.executable,command,IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,request.cwd,ref startup,out child));
            Require(AssignProcessToJobObject(job,child.Process)); assigned=true;
            Require(ResumeThread(child.Thread)!=UInt32.MaxValue);
            Close(ref outWrite); Close(ref errWrite); Close(ref input);
            Send(new { type="started", pid=child.ProcessId });
            var stdout=Forward(outRead,"stdout"); outRead=IntPtr.Zero; var stderr=Forward(errRead,"stderr"); errRead=IntPtr.Zero;
            var control=new Thread(() => { try { while(Console.ReadLine()!=null) Interlocked.Exchange(ref canceled,1); } catch(IOException) {} Interlocked.Exchange(ref canceled,1); });
            control.IsBackground=true; control.Start();
            var watch=Stopwatch.StartNew(); bool timedOut=false,terminated=false;
            for(;;) {
                Accounting accounting; Require(QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero));
                if(accounting.Active==0) break;
                if(!terminated && (canceled!=0 || WaitForSingleObject(parent,0)!=258 || (request.timeoutSec>0 && watch.Elapsed.TotalSeconds>=request.timeoutSec))) {
                    timedOut=request.timeoutSec>0 && watch.Elapsed.TotalSeconds>=request.timeoutSec;
                    Require(TerminateJobObject(job,1)); terminated=true;
                }
                Thread.Sleep(20);
            }
            stdout.Join(); stderr.Join(); completed=true;
            uint code; Require(GetExitCodeProcess(child.Process,out code));
            Send(new { type="result", code=unchecked((int)code), timedOut=timedOut }); return 0;
        } catch(Exception error) {
            if(job!=IntPtr.Zero) TerminateJobObject(job,1);
            if(child.Process!=IntPtr.Zero && !assigned) TerminateProcess(child.Process,1);
            Send(new { type="result", code=(int?)null, timedOut=false, error=error.Message }); return 1;
        } finally {
            Close(ref job); Close(ref child.Thread); Close(ref child.Process); Close(ref parent);
            Close(ref outRead); Close(ref outWrite); Close(ref errRead); Close(ref errWrite); Close(ref input);
            if(attributes!=IntPtr.Zero) { DeleteProcThreadAttributeList(attributes); Marshal.FreeHGlobal(attributes); }
            if(handles!=IntPtr.Zero) Marshal.FreeHGlobal(handles);
        }
    }
}
