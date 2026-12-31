// The setup window's glass and its way into the app (src/setup-window.ts), as a Node addon loaded
// by Electron's main process: Electron 43 has neither. Apple's Liquid Glass where there is one
// (macOS 26), looked up by name so this builds and loads on older systems; frosted glass there.
// Built by scripts/build-native.js into dist/glass.node.
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>

static NSString *const kGlass = @"syntax.glass";
static NSString *const kTint = @"syntax.glass.tint";

// getNativeWindowHandle() gives the address of the window's NSView.
static NSWindow *windowIn(napi_env env, napi_value value) {
  void *data = NULL;
  size_t length = 0;
  bool is = false;
  if (napi_is_buffer(env, value, &is) != napi_ok || !is) return nil;
  if (napi_get_buffer_info(env, value, &data, &length) != napi_ok) return nil;
  if (length != sizeof(void *)) return nil;
  NSView *view = (__bridge NSView *)(*(void **)data);
  return view.window;
}

static double numberIn(napi_env env, napi_value value, double fallback) {
  double number = 0;
  return napi_get_value_double(env, value, &number) == napi_ok ? number : fallback;
}

static napi_value answer(napi_env env, const char *text) {
  napi_value out;
  napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &out);
  return out;
}

// pour(handle, radius): the glass under everything the page draws. "liquid", "frosted" or "none".
static napi_value Pour(napi_env env, napi_callback_info info) {
  size_t count = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  NSWindow *window = count > 0 ? windowIn(env, args[0]) : nil;
  if (!window) return answer(env, "none");
  double radius = count > 1 ? numberIn(env, args[1], 0) : 0;
  NSView *content = window.contentView;
  for (NSView *one in content.subviews)
    if ([one.identifier isEqualToString:kGlass]) return answer(env, "none");

  window.opaque = NO;
  window.backgroundColor = NSColor.clearColor;
  Class liquid = NSClassFromString(@"NSGlassEffectView");
  NSView *glass;
  if (liquid) {
    glass = [[liquid alloc] initWithFrame:content.bounds];
    [glass setValue:@(radius) forKey:@"cornerRadius"];
    // The clear kind (NSGlassEffectViewStyleClear) with a tint of the app's own over it (tint
    // below), so it is as see-through on every Mac, however tinted the person has the system's.
    [glass setValue:@1 forKey:@"style"];
  } else {
    NSVisualEffectView *frosted = [[NSVisualEffectView alloc] initWithFrame:content.bounds];
    frosted.material = NSVisualEffectMaterialUnderWindowBackground;
    frosted.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    frosted.state = NSVisualEffectStateActive;
    frosted.wantsLayer = YES;
    frosted.layer.cornerRadius = radius;
    frosted.layer.masksToBounds = YES;
    glass = frosted;
  }
  glass.identifier = kGlass;
  glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  [content addSubview:glass positioned:NSWindowBelow relativeTo:nil];

  NSView *tint = [[NSView alloc] initWithFrame:content.bounds];
  tint.wantsLayer = YES;
  tint.layer.cornerRadius = radius;
  tint.identifier = kTint;
  tint.autoresizingMask = glass.autoresizingMask;
  [content addSubview:tint positioned:NSWindowAbove relativeTo:glass];
  return answer(env, liquid ? "liquid" : "frosted");
}

// tint(handle, red, green, blue, alpha, ms): what lies on the glass under the page, each 0 to 1.
// Here and not on the page: a page follows its window a frame late, and the window grows.
static napi_value Tint(napi_env env, napi_callback_info info) {
  size_t count = 6;
  napi_value args[6];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  NSWindow *window = count > 5 ? windowIn(env, args[0]) : nil;
  if (!window) return NULL;
  NSColor *colour = [NSColor colorWithSRGBRed:numberIn(env, args[1], 0)
                                        green:numberIn(env, args[2], 0)
                                         blue:numberIn(env, args[3], 0)
                                        alpha:numberIn(env, args[4], 0)];
  for (NSView *one in window.contentView.subviews) {
    if (![one.identifier isEqualToString:kTint]) continue;
    CGColorRef was = one.layer.backgroundColor;
    double seconds = numberIn(env, args[5], 0) / 1000;
    if (was && seconds > 0) {
      CABasicAnimation *change = [CABasicAnimation animationWithKeyPath:@"backgroundColor"];
      change.fromValue = (__bridge id)(one.layer.presentationLayer.backgroundColor ?: was);
      change.duration = seconds;
      [one.layer addAnimation:change forKey:@"tint"];
    }
    one.layer.backgroundColor = colour.CGColor;
  }
  return NULL;
}

// grow(handle, into, ms): the window takes the place and the size of another one.
static napi_value Grow(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  if (count < 3) return NULL;
  NSWindow *window = windowIn(env, args[0]);
  NSWindow *into = windowIn(env, args[1]);
  if (!window || !into) return NULL;
  NSRect frame = into.frame;
  double seconds = numberIn(env, args[2], 0) / 1000;
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
    context.duration = seconds;
    // Off gently and in softly: a small window that fills the screen in one jump is a fright.
    context.timingFunction = [CAMediaTimingFunction functionWithControlPoints:0.5:0:0.12:1];
    [window.animator setFrame:frame display:YES];
  }];
  return NULL;
}

// fade(handle, to, ms): the whole window, glass and shadow too.
static napi_value Fade(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  NSWindow *window = count > 2 ? windowIn(env, args[0]) : nil;
  if (!window) return NULL;
  double to = numberIn(env, args[1], 1);
  double seconds = numberIn(env, args[2], 0) / 1000;
  [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
    context.duration = seconds;
    context.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseOut];
    window.animator.alphaValue = to;
  }];
  return NULL;
}

// notifications(ask): what macOS lets the app's notifications do, as last heard: the authorization
// times ten and the style of the banner (apps/desktop/src/notification-state.ts), -1 before the
// first answer. `ask` forgets it and asks again: the answer comes on a thread of the system's.
static _Atomic int gNotifications = -1;
static napi_value Notifications(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  bool ask = false;
  if (count > 0) napi_get_value_bool(env, args[0], &ask);
  // Without a bundle there is no notification centre, and asking for it ends the program.
  if (ask && NSBundle.mainBundle.bundleIdentifier) {
    gNotifications = -1;
    [UNUserNotificationCenter.currentNotificationCenter
        getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
          gNotifications = (int)settings.authorizationStatus * 10 + (int)settings.alertStyle;
        }];
  }
  napi_value said;
  napi_create_int32(env, gNotifications, &said);
  return said;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor all[] = {
    {"pour", NULL, Pour, NULL, NULL, NULL, napi_enumerable, NULL},
    {"tint", NULL, Tint, NULL, NULL, NULL, napi_enumerable, NULL},
    {"grow", NULL, Grow, NULL, NULL, NULL, napi_enumerable, NULL},
    {"fade", NULL, Fade, NULL, NULL, NULL, napi_enumerable, NULL},
    {"notifications", NULL, Notifications, NULL, NULL, NULL, napi_enumerable, NULL},
  };
  napi_define_properties(env, exports, sizeof(all) / sizeof(all[0]), all);
  return exports;
}
