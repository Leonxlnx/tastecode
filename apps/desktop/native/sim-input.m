// Sends touches, hardware buttons and keys to one booted iOS simulator. simctl can't, so this
// talks to the input service inside the simulator (CoreDevice's dtuhidd, which Xcode 27's
// simulators run) over XPC, the way Xcode's own tools do: CoreSimulator finds the service's
// port in the device (private, loaded at run time, so nothing is linked against it) and each
// event is a small XPC dictionary.
//
//   sim-input <developer dir> <udid>
//
// It prints "ready" once it's connected, then reads a line per event from stdin until stdin
// closes (the host went, or let the device go):
//
//   d x y [edge]   a finger down at x, y: 0 to 1 across and down the screen; edge is where a
//                  system gesture starts (0 none, 1 top, 2 left, 3 bottom, 4 right)
//   m x y [edge]   it moves
//   u x y [edge]   it lifts
//   k usage 1|0    a key down or up, by its USB HID keyboard usage
//   b name 1|0     a hardware button down or up: home or lock
//   w              input is coming (the pointer is over the screen): connect again now if
//                  the connection may have gone stale, so the next press isn't kept waiting
//
// How dtuhidd behaves, and why this is built the way it is: a client connecting makes it
// build the device's virtual touchscreen, buttons and keyboard, which the simulator's event
// system takes a moment to open; events sent before that are lost (a swipe that lost its
// finger-down left SpringBoard stuck mid-gesture). Any client disconnecting cancels them for
// every client, so another app letting go of the device leaves this connection sending into
// nothing. So the connection is made fresh, and waited on until the device has its services,
// before the first event and before a press that comes after a pause.
//
// Problems go to stderr as "error …".
#import <Foundation/Foundation.h>
#import <dlfcn.h>
#import <xpc/xpc.h>

// What's called on CoreSimulator's classes, declared so it compiles.
@interface NSObject (YolrenSimulator)
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSDictionary *)devicesByUDID;
- (mach_port_t)lookup:(NSString *)name error:(NSError **)error;
@end

// libxpc's calls for reaching a service inside a simulator from the Mac.
extern xpc_endpoint_t xpc_endpoint_create_mach_port_4sim(mach_port_t port);
extern xpc_connection_t xpc_connection_create_from_endpoint(xpc_endpoint_t endpoint);
extern void xpc_connection_enable_sim2host_4sim(xpc_connection_t connection);

// The service, which takes every kind of event by its message type.
static NSString *const kService = @"com.apple.coredevice.feature.remote.hid.digitizer";
static const char *kTouchType = "IndigoDigitizerEvent";
static const char *kButtonType = "IndigoButtonEvent";
static const char *kKeyType = "IndigoKeyboardButtonEvent";
// A touch's phase, and a button's or key's state.
enum { kStart = 0, kMove = 1, kEnd = 2 };
enum { kPressed = 1, kReleased = 2 };
// The buttons, by their HID usage (consumer page): Menu is Home, Power is the side button.
static const uint64_t kConsumer = 0x0C, kMenu = 0x40, kPower = 0x30;

// A press after this long without input connects again first.
static const uint64_t kStaleNs = 15 * NSEC_PER_SEC;
// After letting a connection go, how long dtuhidd is given to see it gone (its cancelling the
// services must land before the new connection makes them again).
static const useconds_t kGoneUs = 80 * 1000;
// How long the event system is given to open the services once dtuhidd has made them.
static const useconds_t kOpenUs = 200 * 1000;
// How long dtuhidd has to answer a new connection.
static const int64_t kAnswerNs = 3 * NSEC_PER_SEC;

static id device;
static xpc_connection_t channel;
// Set when the connection broke (from its own queue); it's made again before the next event.
static volatile BOOL broken;
// When input last went out, or the connection was last made.
static uint64_t lastUsed;
// When the last event came in and when it went out, to keep events as far apart as they came
// when a new connection held them up (a tap's press and lift sent together isn't a tap).
static uint64_t lastCame, lastSent;
// Events are handled one at a time here; replies and connection events come on their own queue,
// since this one waits for them.
static dispatch_queue_t work, replies;

static void complain(NSString *what) { fprintf(stderr, "error %s\n", what.UTF8String); }
static uint64_t now(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC); }

static xpc_object_t message(const char *type, BOOL barrier, xpc_object_t payload) {
  xpc_object_t out = xpc_dictionary_create(NULL, NULL, 0);
  xpc_dictionary_set_string(out, "messageType", type);
  xpc_dictionary_set_bool(out, "isBarrier", barrier);
  if (payload) xpc_dictionary_set_value(out, "payload", payload);
  return out;
}

// Lets the old connection go, makes a new one and waits until the device can take input.
static BOOL reconnect(void) {
  if (channel) {
    xpc_connection_cancel(channel);
    channel = nil;
    usleep(kGoneUs);
  }
  broken = NO;
  NSError *error = nil;
  mach_port_t port = [device lookup:kService error:&error];
  if (!port) {
    complain([NSString stringWithFormat:@"this simulator has no input service (%@)",
                                        error.localizedDescription ?: @"not found"]);
    return NO;
  }
  xpc_connection_t made =
      xpc_connection_create_from_endpoint(xpc_endpoint_create_mach_port_4sim(port));
  xpc_connection_set_target_queue(made, replies);
  xpc_connection_set_event_handler(made, ^(xpc_object_t event) {
    if (xpc_get_type(event) != XPC_TYPE_ERROR) return;
    dispatch_async(work, ^{
      if (channel == made) broken = YES;
    });
  });
  xpc_connection_enable_sim2host_4sim(made);
  xpc_connection_resume(made);

  // A barrier is answered once dtuhidd has taken the connection, which it does after making
  // the device's services.
  dispatch_semaphore_t answered = dispatch_semaphore_create(0);
  __block BOOL ok = NO;
  xpc_connection_send_message_with_reply(made, message(kTouchType, YES, NULL), replies,
                                         ^(xpc_object_t reply) {
                                           ok = xpc_get_type(reply) == XPC_TYPE_DICTIONARY;
                                           dispatch_semaphore_signal(answered);
                                         });
  if (dispatch_semaphore_wait(answered, dispatch_time(DISPATCH_TIME_NOW, kAnswerNs)) || !ok) {
    complain(@"the simulator's input service didn't answer");
    xpc_connection_cancel(made);
    return NO;
  }
  usleep(kOpenUs);
  channel = made;
  lastUsed = now();
  return YES;
}

// Before a press: connect again if the connection broke or may have gone stale.
static void freshen(void) {
  if (!channel || broken || now() - lastUsed > kStaleNs) reconnect();
}

static void post(const char *type, xpc_object_t payload, uint64_t came) {
  if (!channel || broken) reconnect();
  if (!channel) return;
  if (lastSent) {
    int64_t behind = (int64_t)(came - lastCame) - (int64_t)(now() - lastSent);
    if (behind > 0) usleep((useconds_t)MIN(behind / 1000, 1000 * 1000));
  }
  xpc_connection_send_message(channel, message(type, NO, payload));
  lastCame = came;
  lastSent = lastUsed = now();
}

static void touch(uint64_t phase, double x, double y, uint64_t edge, uint64_t came) {
  xpc_object_t point = xpc_dictionary_create(NULL, NULL, 0);
  xpc_dictionary_set_double(point, "x", fmin(fmax(x, 0), 1));
  xpc_dictionary_set_double(point, "y", fmin(fmax(y, 0), 1));
  xpc_object_t payload = xpc_dictionary_create(NULL, NULL, 0);
  xpc_dictionary_set_value(payload, "pointOne", point);
  xpc_dictionary_set_uint64(payload, "eventType", phase);
  xpc_dictionary_set_uint64(payload, "edge", edge <= 4 ? edge : 0);
  xpc_dictionary_set_uint64(payload, "target", 0);
  post(kTouchType, payload, came);
}

static void button(uint64_t usage, BOOL down, uint64_t came) {
  xpc_object_t payload = xpc_dictionary_create(NULL, NULL, 0);
  xpc_dictionary_set_uint64(payload, "usagePage", kConsumer);
  xpc_dictionary_set_uint64(payload, "usageCode", usage);
  xpc_dictionary_set_uint64(payload, "state", down ? kPressed : kReleased);
  post(kButtonType, payload, came);
}

static void key(uint64_t usage, BOOL down, uint64_t came) {
  xpc_object_t payload = xpc_dictionary_create(NULL, NULL, 0);
  xpc_dictionary_set_uint64(payload, "usageCode", usage);
  xpc_dictionary_set_uint64(payload, "state", down ? kPressed : kReleased);
  post(kKeyType, payload, came);
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 3) {
      complain(@"usage: sim-input <developer dir> <udid>");
      return 1;
    }
    NSUUID *udid = [[NSUUID alloc] initWithUUIDString:@(argv[2])];
    if (!udid) {
      complain(@"not a device id");
      return 1;
    }
    if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
                RTLD_NOW)) {
      complain([NSString stringWithFormat:@"CoreSimulator: %s", dlerror()]);
      return 1;
    }
    Class contexts = NSClassFromString(@"SimServiceContext");
    if (!contexts || !dlsym(RTLD_DEFAULT, "xpc_endpoint_create_mach_port_4sim") ||
        !dlsym(RTLD_DEFAULT, "xpc_connection_enable_sim2host_4sim")) {
      complain(@"this Mac can't send input to simulators");
      return 1;
    }
    NSError *error = nil;
    id context = [contexts sharedServiceContextForDeveloperDir:@(argv[1]) error:&error];
    device = [[context defaultDeviceSetWithError:&error] devicesByUDID][udid];
    if (!device) {
      complain([NSString stringWithFormat:@"no such simulator (%@)",
                                          error.localizedDescription ?: @"not found"]);
      return 1;
    }
    work = dispatch_queue_create("dev.yolren.sim-input", DISPATCH_QUEUE_SERIAL);
    replies = dispatch_queue_create("dev.yolren.sim-input.replies", DISPATCH_QUEUE_SERIAL);

    __block BOOL ready = NO;
    dispatch_sync(work, ^{ ready = reconnect(); });
    if (!ready) return 1;
    printf("ready\n");
    fflush(stdout);

    char line[256];
    while (fgets(line, sizeof line, stdin)) {
      char what = 0, name[16] = {0};
      double a = 0, b = 0;
      unsigned edge = 0;
      int down = 0;
      uint64_t came = now();
      if (sscanf(line, " b %15s %d", name, &down) == 2) {
        uint64_t usage = strcmp(name, "home") == 0 ? kMenu : strcmp(name, "lock") == 0 ? kPower : 0;
        if (usage) dispatch_async(work, ^{
            if (down) freshen();
            button(usage, down != 0, came);
          });
        continue;
      }
      if (sscanf(line, " %c", &what) == 1 && what == 'w') {
        dispatch_async(work, ^{ freshen(); });
        continue;
      }
      if (sscanf(line, " %c %lf %lf %u", &what, &a, &b, &edge) < 3) continue;
      dispatch_async(work, ^{
        switch (what) {
          case 'd':
            freshen();
            touch(kStart, a, b, edge, came);
            break;
          case 'm': touch(kMove, a, b, edge, came); break;
          case 'u': touch(kEnd, a, b, edge, came); break;
          case 'k':
            if (b != 0) freshen();
            key((uint64_t)a, b != 0, came);
            break;
        }
      });
    }
    // What was sent last gets out before it goes.
    dispatch_semaphore_t flushed = dispatch_semaphore_create(0);
    dispatch_async(work, ^{
      if (channel) xpc_connection_send_barrier(channel, ^{ dispatch_semaphore_signal(flushed); });
      else dispatch_semaphore_signal(flushed);
    });
    dispatch_semaphore_wait(flushed, dispatch_time(DISPATCH_TIME_NOW, 500 * NSEC_PER_MSEC));
  }
  return 0;
}
