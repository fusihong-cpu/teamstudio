using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
class Brand {
 public static int Main(string[] args){
   int[] sizes=new int[]{16,20,24,32,48,64,128,256};
   byte[][] parts=new byte[sizes.Length][];
   for(int i=0;i<sizes.Length;i++){
     int s=sizes[i];
     using(var b=new Bitmap(s,s,PixelFormat.Format32bppArgb))
     using(var g=Graphics.FromImage(b))
     using(var path=new GraphicsPath())
     using(var pen=new Pen(Color.White,2.3f))
     using(var bg=new SolidBrush(Color.FromArgb(22,93,80)))
     using(var gold=new SolidBrush(Color.FromArgb(236,202,134)))
     using(var m=new MemoryStream()){
       g.SmoothingMode=SmoothingMode.AntiAlias;g.ScaleTransform(s/32f,s/32f);
       path.AddArc(1,1,16,16,180,90);path.AddArc(15,1,16,16,270,90);
       path.AddArc(15,15,16,16,0,90);path.AddArc(1,15,16,16,90,90);path.CloseFigure();
       g.FillPath(bg,path);pen.StartCap=pen.EndCap=LineCap.Round;
       g.DrawLine(pen,7,10,12,10);g.DrawBezier(pen,12,10,19,10,14,22,22,22);g.DrawLine(pen,22,22,25,22);
       g.DrawLine(pen,7,22,10,22);g.DrawBezier(pen,10,22,17,22,14,10,21,10);g.DrawLine(pen,21,10,25,10);
       g.FillEllipse(Brushes.White,5,8,4,4);g.FillEllipse(gold,22.3f,19.3f,5.4f,5.4f);
       b.Save(m,ImageFormat.Png);parts[i]=m.ToArray();
     }
   }
   using(var f=new BinaryWriter(File.Open(args[0],FileMode.Create,FileAccess.Write))){
     f.Write((short)0);f.Write((short)1);f.Write((short)sizes.Length);
     int offset=6+16*sizes.Length;
     for(int i=0;i<sizes.Length;i++){
       f.Write((byte)sizes[i]);f.Write((byte)sizes[i]);f.Write((short)0);f.Write((short)1);f.Write((short)32);
       f.Write(parts[i].Length);f.Write(offset);offset+=parts[i].Length;
     }
     foreach(var part in parts)f.Write(part);
   }
   return 0;
 }
}
