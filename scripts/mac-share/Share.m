#import <Cocoa/Cocoa.h>
extern void *archive_read_new(void);
extern int archive_read_support_format_zip(void*), archive_read_open_memory(void*,const void*,size_t), archive_read_next_header(void*,void**),archive_read_free(void*);
extern const char *archive_entry_pathname(void*);
extern long archive_read_data(void*,void*,size_t);
NSString *inspect(NSData *d){
 NSMutableString *s=[NSMutableString stringWithFormat:@"%lu bytes",(unsigned long)d.length];
 if(d.length<4||memcmp(d.bytes,"PK",2))return s;
 void *a=archive_read_new(),*entry;archive_read_support_format_zip(a);
 [s appendString:@" · ZIP"];
 if(!archive_read_open_memory(a,d.bytes,d.length)){
 for(int i=0;i<100&&archive_read_next_header(a,&entry)==0;i++){
 const char *p=archive_entry_pathname(entry);if(!p)continue;
 NSString *ext=[[NSString stringWithUTF8String:p].pathExtension lowercaseString];
 [s appendFormat:@"\n  #%d .%@",i+1,ext.length<=10?ext:@"?"];
 if([@[@"html",@"htm",@"json",@"txt",@"xml",@"md"] containsObject:ext]){
 NSMutableData *buf=[NSMutableData dataWithLength:262144];long n=archive_read_data(a,buf.mutableBytes,buf.length);
 if(n>0){buf.length=n;NSString *t=[[NSString alloc]initWithData:buf encoding:NSUTF8StringEncoding];
 if(t){[s appendFormat:@" UTF-8 (%lu 字符)",(unsigned long)t.length];
 for(NSString *key in @[@"DPTEST123",@"<img",@"<video",@"sender",@"timestamp",@"https://",@"data:image",@"<audio"])if([t localizedCaseInsensitiveContainsString:key])[s appendFormat:@" [%@]",key];}}}
 }}
 archive_read_free(a);return s;
}
@interface ProbeController:NSViewController
@property(strong) NSTextView *logView;
@property BOOL started;
@end
@implementation ProbeController
-(void)loadView{
 self.view=[[NSView alloc]initWithFrame:NSMakeRect(0,0,560,380)];
 NSScrollView *v=[[NSScrollView alloc]initWithFrame:NSMakeRect(12,52,536,315)];v.hasVerticalScroller=YES;
 self.logView=[[NSTextView alloc]initWithFrame:v.bounds];self.logView.editable=NO;self.logView.string=@"DailyPulse · 微信分享测试（仅检测，不导入）\n";v.documentView=self.logView;[self.view addSubview:v];
 NSButton *b=[NSButton buttonWithTitle:@"关闭" target:self action:@selector(done:)];b.frame=NSMakeRect(440,10,100,32);[self.view addSubview:b];self.preferredContentSize=self.view.frame.size;
}
-(void)done:(id)sender{[self.extensionContext completeRequestReturningItems:@[] completionHandler:nil];}
-(void)add:(NSString*)s{dispatch_async(dispatch_get_main_queue(),^{self.logView.string=[self.logView.string stringByAppendingFormat:@"%@\n",s];});}
-(void)viewDidAppear{[super viewDidAppear];if(self.started)return;self.started=YES;
 for(NSExtensionItem *item in self.extensionContext.inputItems){
 [self add:[NSString stringWithFormat:@"正文长度 %lu · 附件 %lu",(unsigned long)item.attributedContentText.length,(unsigned long)item.attachments.count]];
 for(NSItemProvider *p in item.attachments){
 [self add:[p.registeredTypeIdentifiers componentsJoinedByString:@", "]];
 for(NSString *type in p.registeredTypeIdentifiers){
 [p loadItemForTypeIdentifier:type options:nil completionHandler:^(id obj,NSError *error){
 NSString *r=NSStringFromClass([obj class])?:@"读取失败";
 if([obj isKindOfClass:NSURL.class]&&[obj isFileURL]){
 NSURL *u=obj;BOOL access=[u startAccessingSecurityScopedResource];NSNumber *size=nil;[u getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
 NSData *d=size&&size.longLongValue<67108864?[NSData dataWithContentsOfURL:u options:NSDataReadingMappedIfSafe error:nil]:nil;
 r=[NSString stringWithFormat:@"文件 .%@ %@",u.pathExtension,d?inspect(d):@"无法读取或超过64 MiB"];if(access)[u stopAccessingSecurityScopedResource];}
 else if([obj isKindOfClass:NSData.class])r=inspect(obj);
 else if([obj isKindOfClass:NSString.class])r=[NSString stringWithFormat:@"文本 %lu 字符 %@",(unsigned long)[obj length],[obj containsString:@"DPTEST123"]?@"命中 DPTEST123":@""];
 [self add:[NSString stringWithFormat:@"%@ → %@ (%ld)",type,r,(long)error.code]];
 }];}
 }}
}
@end
