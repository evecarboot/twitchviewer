using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Automation;

class WallGuard {
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 static string[] labels={"CGTN","CNA","CNBC Africa","EarthWatch 24-7","NDTV Profit","DW News","NHK WORLD-JAPAN","FOX Weather","Al Jazeera English","CNBC International","ABC News Australia","ABC News Live","Sky News","Bloomberg Television","Schwab Network","BBC News"};
 static string[] ids={"cgtn","cna","cnbc-africa","earthwatch","ndtv-profit","dw","nhk-world","fox-weather","al-jazeera","cnbc-international","abc-australia","abc-news-live","sky-news","bloomberg","schwab-network","bbc-news"};
 static int Fail(string why){Console.Error.WriteLine(why);return 2;}
 [STAThread] static int Main(){
  try {
   IntPtr h=IntPtr.Zero;int n=0;
   foreach(Process p in Process.GetProcessesByName("msedge")){
    using(p){if(p.MainWindowTitle=="Global Video Wall" && p.MainWindowHandle!=IntPtr.Zero){h=p.MainWindowHandle;n++;}}
   }
   if(n!=1||IsIconic(h)||GetForegroundWindow()!=h)return Fail("wall-not-uniquely-foreground");
   var root=AutomationElement.FromHandle(h);
   var grid=root.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"grid"));
   var peek=root.FindFirst(TreeScope.Descendants,new PropertyCondition(AutomationElement.AutomationIdProperty,"peek-tab"));
   if(grid==null||peek==null||peek.Current.IsOffscreen)return Fail("wall-not-collapsed");
   Rect b=grid.Current.BoundingRectangle;
   if(Math.Abs(b.Width-3840)>8||Math.Abs(b.Height-2160)>8)return Fail("grid-not-4k");
   var elems=grid.FindAll(TreeScope.Descendants,Condition.TrueCondition);
   var results=new List<string>();var names=new List<string>();Rect drag=Rect.Empty;bool pending=false;
   foreach(AutomationElement a in elems){
    string name=a.Current.Name;var type=a.Current.ControlType;
    if(name=="Drag to reorder"){
     if(pending)return Fail("missing-tile-controls");
     pending=true;drag=a.Current.BoundingRectangle;names.Clear();continue;
    }
    if(!pending)continue;
    if(type==ControlType.Text)names.Add(name);
    if(name.StartsWith("Viewing priority tier",StringComparison.Ordinal)){
     int i=results.Count;if(i>=16)return Fail("too-many-tiles");
     if(Math.Abs(drag.X-(b.X+(i%4)*b.Width/4))>25 || Math.Abs(drag.Y-(b.Y+(i/4)*b.Height/4))>35)return Fail("tile-position-changed-"+i);
     bool normal=names.Contains(labels[i]);
     bool fallback=false;
     if(i==9)foreach(string s in names)if(s.StartsWith("CNBC International",StringComparison.Ordinal)&&s.Contains("France 24 English"))fallback=true;
     if(!normal&&!fallback)return Fail("tile-label-changed-"+i);
     bool live=names.Contains("LIVE"), fb=names.Contains("FALLBACK");
     results.Add(fallback&&fb?"france-24":normal&&live&&!fb?ids[i]:"-");
     pending=false;
    }
   }
   if(pending||results.Count!=16||GetForegroundWindow()!=h)return Fail("layout-incomplete-or-focus-changed");
   Console.WriteLine(String.Join("|",results.ToArray()));return 0;
  }catch(Exception ex){return Fail("uia-failed-"+ex.GetType().Name);}
 }
}