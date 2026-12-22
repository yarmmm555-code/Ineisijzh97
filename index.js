(function (exports) {
  "use strict";

  const { registerCommand } = vendetta.commands;
  const { findByProps, findByStoreName } = vendetta.metro;
  const { showToast } = vendetta.ui.toasts;
  const RN = vendetta.metro.common.ReactNative;

  const FluxDispatcher = findByProps("dispatch", "subscribe");
  const UserStore = findByStoreName("UserStore");
  const MessageStore = findByStoreName("MessageStore");
  const GuildMemberStore = findByStoreName("GuildMemberStore");
  const UserFetcher = findByProps("getUser", "fetchCurrentUser");
  const ProfileFetcher = findByProps("fetchProfile");

  let unregisters = [];
  let fakes = []; // { channelId, id }
  let counter = 0;

  const DISCORD_EPOCH = 1420070400000;

  // ايدي مبني على الوقت المحدد عشان الرسالة تترتب مكانها الصحيح
  const makeId = (ms) =>
    String(Math.max(ms - DISCORD_EPOCH, 0)) +
    String(100000 + (counter++ % 900000));

  // ---------- تحليل الوقت ----------
  function parseTime(input) {
    if (!input) return new Date();
    let s = String(input).trim();
    const now = new Date();

    // نسبي: -30m / -2h / -3d
    let m = s.match(/^-(\d+)\s*([mhd])$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      const unit = m[2].toLowerCase();
      const mult = unit === "m" ? 60000 : unit === "h" ? 3600000 : 86400000;
      return new Date(now.getTime() - n * mult);
    }

    // أمس / yesterday (+ وقت اختياري)
    m = s.match(/^(?:أمس|امس|yesterday)\s*(\d{1,2}):(\d{2})?$/i);
    if (m) {
      const d = new Date(now);
      d.setDate(d.getDate() - 1);
      d.setHours(parseInt(m[1], 10), parseInt(m[2] ?? "0", 10), 0, 0);
      return d;
    }
    if (/^(?:أمس|امس|yesterday)$/i.test(s)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 1);
      return d;
    }

    // وقت فقط: 06:18
    m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      const d = new Date(now);
      d.setHours(parseInt(m[1], 10), parseInt(m[2], 10), 0, 0);
      return d;
    }

    // تاريخ + وقت: 2026-12-22 06:18 (أو بدون وقت)
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
    if (m) {
      return new Date(
        parseInt(m[1], 10),
        parseInt(m[2], 10) - 1,
        parseInt(m[3], 10),
        parseInt(m[4] ?? "0", 10),
        parseInt(m[5] ?? "0", 10),
        0,
        0
      );
    }

    // محاولة أخيرة
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }

  const getImageSize = (url) =>
    new Promise((resolve) => {
      const t = setTimeout(() => resolve({ width: 400, height: 300 }), 3000);
      try {
        RN.Image.getSize(
          url,
          (width, height) => {
            clearTimeout(t);
            resolve({ width, height });
          },
          () => {
            clearTimeout(t);
            resolve({ width: 400, height: 300 });
          }
        );
      } catch (e) {
        clearTimeout(t);
        resolve({ width: 400, height: 300 });
      }
    });

  const toAuthor = (u) => ({
    id: u.id,
    username: u.username,
    global_name: u.globalName,
    discriminator: u.discriminator,
    avatar: u.avatar,
    bot: false,
  });

  const plugin = {
    onLoad() {
      // ---------- /fake ----------
      unregisters.push(
        registerCommand({
          name: "fake",
          displayName: "fake",
          description: "Local fake message",
          displayDescription: "رسالة محلية بإسم شخص",
          applicationId: "-1",
          inputType: 1,
          type: 1,
          options: [
            {
              name: "id",
              displayName: "id",
              description: "User ID",
              displayDescription: "ايدي الشخص",
              type: 3,
              required: true,
            },
            {
              name: "msg",
              displayName: "msg",
              description: "Message",
              displayDescription: "الرسالة (اختياري لو فيه صورة)",
              type: 3,
              required: false,
            },
            {
              name: "image",
              displayName: "image",
              description: "Direct image URL",
              displayDescription: "رابط صورة مباشر (اختياري)",
              type: 3,
              required: false,
            },
            {
              name: "reply",
              displayName: "reply",
              description: "Message ID to reply to",
              displayDescription: "ايدي رسالة للرد عليها (اختياري)",
              type: 3,
              required: false,
            },
            {
              name: "time",
              displayName: "time",
              description: "Date/time, e.g. 2026-12-22 06:18 or 06:18 or -30m",
              displayDescription: "الوقت والتاريخ (اختياري) مثل 06:18 أو -30m",
              type: 3,
              required: false,
            },
          ],
          async execute(args, ctx) {
            const get = (n) => args.find((a) => a.name === n)?.value;
            const id = String(get("id") ?? "").trim();
            const msg = String(get("msg") ?? "");
            const imageUrl = get("image") ? String(get("image")).trim() : null;
            const replyId = get("reply") ? String(get("reply")).trim() : null;
            const timeInput = get("time") ? String(get("time")).trim() : null;
            const channelId = ctx.channel.id;
            const guildId = ctx.guild?.id;

            if (!msg && !imageUrl) {
              showToast("❌ اكتب رسالة أو حط رابط صورة");
              return;
            }

            // --- الوقت ---
            const when = parseTime(timeInput);
            if (!when) {
              showToast("❌ صيغة الوقت غلط، مثال: 2026-12-22 06:18");
              return;
            }

            // --- المستخدم ---
            let user = UserStore.getUser(id);
            if (!user) {
              try {
                user = await UserFetcher.getUser(id);
              } catch (e) {
                showToast("❌ ما لقيت هذا الايدي");
                return;
              }
            }

            // --- النك نيم وأفتار السيرفر ---
            let member = null;
            if (guildId) {
              const m = GuildMemberStore.getMember(guildId, id);
              if (m) {
                member = {
                  nick: m.nick ?? null,
                  avatar: m.avatar ?? null,
                  roles: m.roles ?? [],
                  joined_at: m.joinedAt ?? null,
                  deaf: false,
                  mute: false,
                };
              } else if (ProfileFetcher?.fetchProfile) {
                try {
                  const p = await ProfileFetcher.fetchProfile(id, {
                    guildId,
                    withMutualGuilds: false,
                  });
                  const gm = p?.guild_member ?? p?.body?.guild_member;
                  if (gm) {
                    member = {
                      nick: gm.nick ?? null,
                      avatar: gm.avatar ?? null,
                      roles: gm.roles ?? [],
                      joined_at: gm.joined_at ?? null,
                      deaf: false,
                      mute: false,
                    };
                  }
                } catch (e) {}
              }
            }

            // --- الريبلاي والشعاع الأصفر ---
            const me = UserStore.getCurrentUser();
            let replyData = {};
            let mentions = [];

            if (replyId) {
              const refMsg = MessageStore.getMessage(channelId, replyId);
              if (refMsg) {
                replyData = {
                  type: 19,
                  message_reference: {
                    message_id: replyId,
                    channel_id: channelId,
                    guild_id: guildId,
                  },
                  referenced_message: refMsg,
                };
                if (refMsg.author?.id === me.id) {
                  mentions = [toAuthor(me)];
                }
              }
            }

            // --- الصورة ---
            let attachments = [];
            if (imageUrl) {
              const { width, height } = await getImageSize(imageUrl);
              const filename =
                imageUrl.split("?")[0].split("/").pop() || "image.png";
              attachments = [
                {
                  id: makeId(when.getTime()),
                  filename,
                  size: 0,
                  url: imageUrl,
                  proxy_url: imageUrl,
                  width,
                  height,
                  content_type: "image/png",
                },
              ];
            }

            const mid = makeId(when.getTime());
            fakes.push({ channelId, id: mid });

            FluxDispatcher.dispatch({
              type: "MESSAGE_CREATE",
              channelId,
              optimistic: false,
              isPushNotification: false,
              message: {
                id: mid,
                type: 0,
                content: msg,
                channel_id: channelId,
                guild_id: guildId,
                author: toAuthor(user),
                ...(member ? { member } : {}),
                attachments,
                embeds: [],
                mentions,
                mention_roles: [],
                mention_everyone: false,
                pinned: false,
                tts: false,
                flags: 0,
                components: [],
                timestamp: when.toISOString(),
                edited_timestamp: null,
                ...replyData,
              },
            });
          },
        })
      );

      // ---------- /fakeclear ----------
      unregisters.push(
        registerCommand({
          name: "fakeclear",
          displayName: "fakeclear",
          description: "Remove all local fake messages",
          displayDescription: "مسح كل الرسائل الوهمية",
          applicationId: "-1",
          inputType: 1,
          type: 1,
          options: [],
          execute() {
            const count = fakes.length;
            for (const f of fakes) {
              FluxDispatcher.dispatch({
                type: "MESSAGE_DELETE",
                channelId: f.channelId,
                id: f.id,
              });
            }
            fakes = [];
            showToast(`🗑️ انمسح ${count} رسالة وهمية`);
          },
        })
      );
    },

    onUnload() {
      unregisters.forEach((u) => u && u());
      unregisters = [];
    },
  };

  exports.default = plugin;
  Object.defineProperty(exports, "__esModule", { value: true });
  return exports;
})({});
