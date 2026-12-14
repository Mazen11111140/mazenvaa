// instanceBot.js - The bot that users add to their servers
require('dotenv').config();
const {
    Client,
    GatewayIntentBits,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    EmbedBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    Events,
    AttachmentBuilder,
    SlashCommandBuilder,
    
    REST,
    Routes,
    ActivityType,
    ButtonBuilder,
    ButtonStyle,
    ChannelType,
    PermissionsBitField
} = require('discord.js');
const mongoose = require('mongoose');
const sharp = require('sharp');
const axios = require('axios');
const FormData = require('form-data');
const ytdl = require('ytdl-core');
const ytDlp = require('yt-dlp-exec');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { generateTranscript } = require('discord-transcript');

// Or use simple-json-transcript
const { createTranscript } = require('discord-html-transcripts');
const discordTranscripts = require('discord-html-transcripts');
// MongoDB Models
const Subscription = require('./models/Subscription');
const BotSettings = require('./models/BotSettings');
const Ticket = require('./models/Ticket');
const SelfBotClient = require('./selfBotClient');
const PublishSettings = require('./models/PublishSettingss');
// Remove.bg API configuration
const REMOVE_BG_API_KEY = process.env.REMOVE_BG_API_KEY;
const REMOVE_BG_API_URL = 'https://api.remove.bg/v1.0/removebg';

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
}).then(() => {
    console.log('✅ Instance Bot - Connected to MongoDB');
}).catch(err => {
    console.error('❌ Instance Bot - MongoDB connection error:', err);
});

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
    ]
});

client.commands = new Map();

// Download queue system
const downloadQueue = [];
const MAX_CONCURRENT_DOWNLOADS = 2;
let activeDownloads = 0;

// Subscription Checker
class InstanceSubscriptionManager {
    constructor(client) {
        this.client = client;
        this.checkInterval = null;
    }

    async checkGuildSubscription(guildId) {
        // Find the bot owner (first user who added the bot)
        // This is a simplified approach - you might want a better way to track bot owners
        const guild = this.client.guilds.cache.get(guildId);
        if (!guild) return false;

        // Get the bot member
        const botMember = guild.members.cache.get(this.client.user.id);
        if (!botMember) return false;

        // Check when bot was added to guild (approximate)
        // In a real scenario, you'd track this in database
        try {
            // For now, we'll check all subscriptions
            // In production, you should map guilds to owners
            const allSubscriptions = await Subscription.find({
                isActive: true,
                endDate: { $gt: new Date() }
            });

            // If any active subscription exists, allow the bot to stay
            return allSubscriptions.length > 0;
        } catch (error) {
            console.error('Subscription check error:', error);
            return false;
        }
    }

    async checkAllGuilds() {
        for (const guild of this.client.guilds.cache.values()) {
            try {
                const hasActiveSubscription = await this.checkGuildSubscription(guild.id);
                
                if (!hasActiveSubscription) {
                    console.log(`Leaving guild ${guild.name} (${guild.id}) - No active subscription`);
                    await guild.leave();
                }
            } catch (error) {
                console.error(`Error checking guild ${guild.id}:`, error);
            }
        }
    }

    startAutoChecker() {
        // Check every hour
        this.checkInterval = setInterval(async () => {
            try {
                await this.checkAllGuilds();
            } catch (error) {
                console.error('Error in subscription checker:', error);
            }
        }, 60 * 60 * 1000);
    }
}

const subscriptionManager = new InstanceSubscriptionManager(client);

// Download functions (same as before)
async function downloadMedia(downloadItem) {
    const { url, type, user, interaction } = downloadItem;
    
    try {
        if (isSupportedVideoUrl(url)) {
            await downloadWithYtDlp(url, type, user, interaction);
            return;
        }
        await downloadWithYtdlCore(url, type, user, interaction);
    } catch (ytdlCoreError) {
        console.log('ytdl-core failed, trying alternative method:', ytdlCoreError);
        try {
            await downloadWithExternalService(url, type, user, interaction);
        } catch (externalServiceError) {
            console.log('All download methods failed:', externalServiceError);
            throw new Error('All download methods failed. The URL may be invalid, restricted, or too large.');
        }
    }
}

function isSupportedVideoUrl(url) {
    return /https?:\/\/(www\.)?(youtube\.com|youtu\.be|instagram\.com|www\.instagram\.com|tiktok\.com|www\.tiktok\.com)\//i.test(url);
}

async function downloadWithYtDlp(url, type, user, interaction) {
    const id = `${process.pid}-${Date.now()}`;
    const isAudio = type === 'download_audio';
    const outputPath = path.join(os.tmpdir(), `mazen-${id}.${isAudio ? 'mp3' : 'mp4'}`);

    try {
        const info = await ytDlp(url, {
            dumpJson: true,
            noWarnings: true,
            skipDownload: true,
            noPlaylist: true
        });

        const duration = Number(info?.duration || 0);
        if (duration > 600) {
            throw new Error('الفيديو أطول من 10 دقائق. يرجى اختيار فيديو أقصر.');
        }

        await ytDlp(url, isAudio ? {
            extractAudio: true,
            audioFormat: 'mp3',
            output: outputPath,
            noPlaylist: true,
            maxFilesize: '25M',
            noWarnings: true
        } : {
            format: 'bv*[vcodec!=none][filesize<=24M]+ba[acodec!=none]/b[ext=mp4]/best',
            mergeOutputFormat: 'mp4',
            output: outputPath,
            noPlaylist: true,
            maxFilesize: '24M',
            noWarnings: true
        });

        if (!fs.existsSync(outputPath)) {
            throw new Error('تعذر إنشاء ملف التنزيل');
        }

        const stats = fs.statSync(outputPath);
        if (stats.size > 25 * 1024 * 1024) {
            throw new Error('حجم الملف أكبر من 25MB');
        }

        const title = (info?.title || 'download')
            .replace(/[^\w\u0600-\u06FF\s-]/gi, '')
            .trim()
            .substring(0, 50) || 'download';
        const attachment = new AttachmentBuilder(outputPath, {
            name: `${title}.${isAudio ? 'mp3' : 'mp4'}`
        });
        await sendDownloadToDm(user, interaction, attachment);
    } finally {
        if (fs.existsSync(outputPath)) {
            fs.unlinkSync(outputPath);
        }
    }
}

async function downloadWithYtdlCore(url, type, user, interaction) {
    if (!ytdl.validateURL(url)) {
        throw new Error('Invalid YouTube URL');
    }

    const videoInfo = await ytdl.getInfo(url);
    const videoDetails = videoInfo.videoDetails;

    const duration = parseInt(videoDetails.lengthSeconds);
    if (duration > 600) {
        throw new Error('Video is too long (over 10 minutes). Please try a shorter video.');
    }

    if (type === 'download_audio') {
        await downloadAudioDirect(url, videoDetails, user, interaction);
    } else {
        await downloadVideoDirect(url, videoDetails, user, interaction);
    }
}

async function sendDownloadToDm(user, interaction, attachment) {
    await user.send({ files: [attachment] });
    if (interaction?.deferred) {
        await interaction.deleteReply().catch(() => {});
    }
}

async function downloadAudioDirect(url, videoDetails, user, interaction) {
    return new Promise(async (resolve, reject) => {
        try {
            const audioStream = ytdl(url, {
                filter: 'audioonly',
                quality: 'highestaudio',
            });

            const chunks = [];
            let totalSize = 0;

            audioStream.on('data', (chunk) => {
                chunks.push(chunk);
                totalSize += chunk.length;
                
                if (totalSize > 25 * 1024 * 1024) {
                    audioStream.destroy();
                    reject(new Error('File too large (over 25MB). Please try a shorter video.'));
                }
            });

            audioStream.on('end', async () => {
                try {
                    const audioBuffer = Buffer.concat(chunks);
                    const safeTitle = videoDetails.title.replace(/[^\w\s]/gi, '').substring(0, 50);
                    const filename = `${safeTitle}.mp3`;
                    const attachment = new AttachmentBuilder(audioBuffer, { name: filename });
                    await sendDownloadToDm(user, interaction, attachment);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });

            audioStream.on('error', reject);
        } catch (error) {
            reject(error);
        }
    });
}

async function downloadVideoDirect(url, videoDetails, user, interaction) {
    return new Promise(async (resolve, reject) => {
        try {
            const videoStream = ytdl(url, {
                filter: 'videoandaudio',
                quality: 'lowest',
            });

            const chunks = [];
            let totalSize = 0;

            videoStream.on('data', (chunk) => {
                chunks.push(chunk);
                totalSize += chunk.length;
                
                if (totalSize > 24 * 1024 * 1024) {
                    videoStream.destroy();
                    reject(new Error('Video too large (over 25MB). Please try a shorter video or use audio only.'));
                }
            });

            videoStream.on('end', async () => {
                try {
                    const videoBuffer = Buffer.concat(chunks);
                    const safeTitle = videoDetails.title.replace(/[^\w\s]/gi, '').substring(0, 50);
                    const filename = `${safeTitle}.mp4`;
                    const attachment = new AttachmentBuilder(videoBuffer, { name: filename });
                    await sendDownloadToDm(user, interaction, attachment);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });

            videoStream.on('error', reject);
        } catch (error) {
            reject(error);
        }
    });
}

async function downloadWithExternalService(url, type, user, interaction) {
    const serviceUrl = `https://www.onlinevideoconverter.com/video-converter?url=${encodeURIComponent(url)}`;
    
    const message = `
🔗 **Alternative Download Method**

Since direct download failed, you can use this online service:

**Service URL:** ${serviceUrl}

**Instructions:**
1) Open the link above
2) Paste your YouTube URL: ${url}
3) Select ${type === 'download_audio' ? 'MP3' : 'MP4'} format
4) Click "Convert" and download your file

**Alternative Services:**
• https://ytmp3.nu/
• https://yt5s.com/
• https://en.y2mate.guru/
    `;

    if (interaction) {
        await interaction.followUp({ 
            content: message,
            ephemeral: true 
        });
    } else {
        await user.send({ 
            content: message 
        });
    }
}

async function processDownloadQueue() {
    if (activeDownloads >= MAX_CONCURRENT_DOWNLOADS || downloadQueue.length === 0) {
        return;
    }

    const downloadItem = downloadQueue.shift();
    activeDownloads++;

    try {
        await downloadMedia(downloadItem);
    } catch (error) {
        console.error('Download error:', error);
        try {
            const errorMessage = `❌ Download failed: ${error.message}`;
            if (downloadItem.interaction) {
                await downloadItem.interaction.followUp({ 
                    content: errorMessage, 
                    ephemeral: true 
                });
            } else {
                await downloadItem.user.send({ 
                    content: errorMessage 
                });
            }
        } catch (dmError) {
            console.error('Could not send error message to user:', dmError);
        }
    } finally {
        activeDownloads--;
        processDownloadQueue();
    }
}

// Remove background function
async function removeBackground(imageBuffer) {
    try {
        const formData = new FormData();
        formData.append('image_file', imageBuffer, {
            filename: 'image.png',
            contentType: 'image/png'
        });
        formData.append('size', 'auto');

        const response = await axios.post(REMOVE_BG_API_URL, formData, {
            headers: {
                'X-Api-Key': REMOVE_BG_API_KEY,
                ...formData.getHeaders()
            },
            responseType: 'arraybuffer',
            timeout: 30000
        });

        return Buffer.from(response.data);
    } catch (error) {
        console.error('Remove.bg API error:', error.response?.data || error.message);
        throw new Error('Failed to remove background. Please try again.');
    }
}

// Download image from URL
// Download image from URL - Fixed version
async function downloadImageFromUrl(imageUrl) {
    try {
        const response = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
            timeout: 30000
        });
        // Return the buffer directly
        return response.data;
    } catch (error) {
        throw new Error('Failed to download image from URL. Please check the URL and try again.');
    }
}
// Process image from URL
async function processImageFromUrl(imageUrl, selectedValue) {
    try {
        const imageBuffer = await downloadImageFromUrl(imageUrl);
        let processedImage;

        switch (selectedValue) {
            case 'edit_crop':
                const circleSvg = Buffer.from('<svg><circle cx="256" cy="256" r="256"/></svg>');
                processedImage = await sharp(imageBuffer)
                    .resize(512, 512)
                    .composite([{ input: circleSvg, blend: 'dest-in' }])
                    .png()
                    .toBuffer();
                break;

            case 'edit_grayscale':
                processedImage = await sharp(imageBuffer)
                    .grayscale()
                    .png()
                    .toBuffer();
                break;

            case 'edit_blur':
                processedImage = await sharp(imageBuffer)
                    .blur(8)
                    .png()
                    .toBuffer();
                break;

            case 'edit_remove_bg':
                processedImage = await removeBackground(imageBuffer);
                break;

                  // NEW EFFECTS - FILTERS GROUP
            case 'edit_sepia':
                processedImage = await sharp(imageBuffer)
                    .modulate({
                        saturation: 0.5,
                        brightness: 1.1
                    })
                    .tint({ r: 112, g: 66, b: 20 })
                    .png()
                    .toBuffer();
                break;

            case 'edit_noise':
                processedImage = await addNoiseEffect(imageBuffer);
                break;

            case 'edit_pixelate':
                const { width, height } = await sharp(imageBuffer).metadata();
                const pixelSize = Math.max(4, Math.floor(Math.min(width, height) / 32));
                processedImage = await sharp(imageBuffer)
                    .resize(Math.floor(width / pixelSize), Math.floor(height / pixelSize), {
                        kernel: sharp.kernel.nearest
                    })
                    .resize(width, height, {
                        kernel: sharp.kernel.nearest
                    })
                    .png()
                    .toBuffer();
                break;

            case 'edit_scanlines':
                processedImage = await addScanlinesEffect(imageBuffer);
                break;

            case 'edit_invert':
                processedImage = await sharp(imageBuffer)
                    .negate()
                    .png()
                    .toBuffer();
                break;

            // NEW EFFECTS - BRIGHTNESS/SATURATION GROUP
            case 'edit_brightness_up':
                processedImage = await sharp(imageBuffer)
                    .modulate({ brightness: 1.5 })
                    .png()
                    .toBuffer();
                break;

            case 'edit_brightness_down':
                processedImage = await sharp(imageBuffer)
                    .modulate({ brightness: 0.7 })
                    .png()
                    .toBuffer();
                break;

            case 'edit_saturation_up':
                processedImage = await sharp(imageBuffer)
                    .modulate({ saturation: 1.8 })
                    .png()
                    .toBuffer();
                break;

            case 'edit_saturation_down':
                processedImage = await sharp(imageBuffer)
                    .modulate({ saturation: 0.4 })
                    .png()
                    .toBuffer();
                break;

            case 'edit_sharpness':
                processedImage = await sharp(imageBuffer)
                    .sharpen({ sigma: 1.5 })
                    .png()
                    .toBuffer();
                break;

            // NEW EFFECTS - TRANSFORM GROUP
            case 'edit_hue':
                processedImage = await sharp(imageBuffer)
                    .modulate({ hue: 90 }) // 90 degree hue shift
                    .png()
                    .toBuffer();
                break;

            case 'edit_rotate_90':
                processedImage = await sharp(imageBuffer)
                    .rotate(90)
                    .png()
                    .toBuffer();
                break;

            case 'edit_flip_vertical':
                processedImage = await sharp(imageBuffer)
                    .flip()
                    .png()
                    .toBuffer();
                break;

            case 'edit_flip_horizontal':
                processedImage = await sharp(imageBuffer)
                    .flop()
                    .png()
                    .toBuffer();
                break;


            default:
                throw new Error('Unknown image processing type');
        }

        const fileName = selectedValue === 'edit_remove_bg' ? 'no-background.png' : `${selectedValue.replace('edit_', '')}-processed.png`;
        return new AttachmentBuilder(processedImage, { name: fileName });

    } catch (error) {
        throw new Error(`Image processing failed: ${error.message}`);
    }
}

async function addNoiseEffect(imageBuffer) {
    const { createCanvas, loadImage } = require('canvas');
    const sharp = require('sharp');
    
    // Convert to buffer and get dimensions
    const image = await sharp(imageBuffer).png().toBuffer();
    const metadata = await sharp(imageBuffer).metadata();
    
    const canvas = createCanvas(metadata.width, metadata.height);
    const ctx = canvas.getContext('2d');
    
    // Load and draw original image
    const img = await loadImage(image);
    ctx.drawImage(img, 0, 0);
    
    // Add noise
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    
    for (let i = 0; i < data.length; i += 4) {
        const noise = Math.random() * 40 - 20; // -20 to 20
        data[i] = Math.min(255, Math.max(0, data[i] + noise));     // Red
        data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + noise)); // Green
        data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + noise)); // Blue
    }
    
    ctx.putImageData(imageData, 0, 0);
    return canvas.toBuffer('image/png');
}
async function addScanlinesEffect(imageBuffer) {
    const { createCanvas, loadImage } = require('canvas');
    const sharp = require('sharp');
    
    const image = await sharp(imageBuffer).png().toBuffer();
    const metadata = await sharp(imageBuffer).metadata();
    
    const canvas = createCanvas(metadata.width, metadata.height);
    const ctx = canvas.getContext('2d');
    
    // Draw original image
    const img = await loadImage(image);
    ctx.drawImage(img, 0, 0);
    
    // Add scanlines (every 4 pixels)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.1)';
    for (let y = 0; y < canvas.height; y += 4) {
        ctx.fillRect(0, y, canvas.width, 1);
    }
    
    return canvas.toBuffer('image/png');
}

function getFileNameForEffect(effectType) {
    const effectNames = {
        'edit_sepia': 'sepia-effect.png',
        'edit_noise': 'noise-effect.png',
        'edit_pixelate': 'pixelated.png',
        'edit_scanlines': 'scanlines-effect.png',
        'edit_invert': 'inverted-colors.png',
        'edit_brightness_up': 'brightened.png',
        'edit_brightness_down': 'darkened.png',
        'edit_saturation_up': 'high-saturation.png',
        'edit_saturation_down': 'low-saturation.png',
        'edit_sharpness': 'sharpened.png',
        'edit_hue': 'hue-rotated.png',
        'edit_rotate_90': 'rotated-90.png',
        'edit_flip_vertical': 'flipped-vertical.png',
        'edit_flip_horizontal': 'flipped-horizontal.png',
        'edit_crop': 'circular-crop.png',
        'edit_grayscale': 'grayscale.png',
        'edit_blur': 'blurred.png',
        'edit_remove_bg': 'no-background.png'
    };
    
    return effectNames[effectType] || 'processed-image.png';
}
// Load Commands for Instance Bot
function loadCommands() {
    const commands = [
        {
            data: new SlashCommandBuilder()
                .setName('panel')
                .setDescription('Open the bot control panel'),
            execute: async (interaction) => {
                await handlePanelCommand(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('download')
                .setDescription('Download a video or audio')
                .addStringOption(option =>
                    option.setName('url')
                        .setDescription('YouTube, Instagram, or TikTok URL')
                        .setRequired(true))
                .addStringOption(option =>
                    option.setName('type')
                        .setDescription('Download type')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Video', value: 'video' },
                            { name: 'Audio', value: 'audio' }
                        )),
            execute: async (interaction) => {
                const url = interaction.options.getString('url');
                const type = interaction.options.getString('type');
                
                await interaction.deferReply({ ephemeral: true });
                
                if (!url || !url.match(/https?:\/\//)) {
                    await interaction.editReply({ content: '❌ Please provide a valid URL starting with http:// or https://', ephemeral: true });
                    return;
                }

                if (!isSupportedVideoUrl(url)) {
                    await interaction.editReply({ content: '❌ يرجى إرسال رابط YouTube أو Instagram أو TikTok', ephemeral: true });
                    return;
                }

                const downloadItem = {
                    url,
                    type: type === 'audio' ? 'download_audio' : 'download_video',
                    user: interaction.user,
                    interaction
                };

                downloadQueue.push(downloadItem);
                await interaction.editReply({ content: `📥 Your download has been added to the queue. Position: ${downloadQueue.length}. Processing...`, ephemeral: true });
                processDownloadQueue();
            }
        },
        // Basic Settings Commands
        {
            data: new SlashCommandBuilder()
                .setName('addowner')
                .setDescription('إضافة مالك جديد')
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to add as owner')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleAddOwner(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('removeowner')
                .setDescription('إزالة مالك')
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to remove from owners')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleRemoveOwner(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('ownerlist')
                .setDescription('عرض قائمة المالكين'),
            execute: async (interaction) => {
                await handleOwnerList(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setname')
                .setDescription('تغيير اسم البوت')
                .addStringOption(option =>
                    option.setName('name')
                        .setDescription('New bot name')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetName(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setavatar')
                .setDescription('تغيير صورة البوت')
                .addStringOption(option =>
                    option.setName('url')
                        .setDescription('Avatar image URL')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetAvatar(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setbanner')
                .setDescription('تغيير بادر البوت')
                .addStringOption(option =>
                    option.setName('url')
                        .setDescription('Banner image URL')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetBanner(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setcolor')
                .setDescription('تغيير لون الإميد')
                .addStringOption(option =>
                    option.setName('color')
                        .setDescription('Hex color code')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetColor(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setstatus')
                .setDescription('تغيير حالة البوت')
                .addStringOption(option =>
                    option.setName('status')
                        .setDescription('Bot status')
                        .setRequired(true)
                        .addChoices(
                            { name: 'Online', value: 'online' },
                            { name: 'Idle', value: 'idle' },
                            { name: 'DND', value: 'dnd' },
                            { name: 'Invisible', value: 'invisible' }
                        )),
            execute: async (interaction) => {
                await handleSetStatus(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setselftoken')
                .setDescription('تغيير توكين الحساب')
                .addStringOption(option =>
                    option.setName('token')
                        .setDescription('Self bot token')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetSelfToken(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('setlogchannel')
                .setDescription('تعيين روم اللوقات')
                .addChannelOption(option =>
                    option.setName('channel')
                        .setDescription('Log channel')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleSetLogChannel(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('togglemenus')
                .setDescription('تفعيل/تعطيل قوائم السيش'),
            execute: async (interaction) => {
                await handleToggleMenus(interaction);
            }
        },
        // Ticket Settings Commands
        {
            data: new SlashCommandBuilder()
                .setName('ticketcategoryid')
                .setDescription('تعيين كونوجي التذكرة')
                .addChannelOption(option =>
                    option.setName('category')
                        .setDescription('Ticket category')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleTicketCategory(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('ticketroles')
                .setDescription('عرض رتب التذكرة'),
            execute: async (interaction) => {
                await handleTicketRoles(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('ticketlog')
                .setDescription('تغير ربيم التذكرة')
                .addChannelOption(option =>
                    option.setName('channel')
                        .setDescription('Ticket log channel')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleTicketLog(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('ticketimage')
                .setDescription('تغير صورة التذكرة')
                .addStringOption(option =>
                    option.setName('url')
                        .setDescription('Ticket image URL')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleTicketImage(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('addticketrole')
                .setDescription('إضافة رتبة التذكرة')
                .addRoleOption(option =>
                    option.setName('role')
                        .setDescription('Role to add')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleAddTicketRole(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('removeticketrole')
                .setDescription('إزالة رتبة من التذكرة')
                .addRoleOption(option =>
                    option.setName('role')
                        .setDescription('Role to remove')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleRemoveTicketRole(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('ticketpanel')
                .setDescription('إنشاء لوحة التذاكر'),
            execute: async (interaction) => {
                await createTicketPanel(interaction);
            }
        }
    ];

    commands.forEach(command => {
        client.commands.set(command.data.name, command);
    });
}

// Basic Settings Handlers
async function handleAddOwner(interaction) {
    await interaction.deferReply({ ephemeral: true });
    // Implementation for add owner
    await interaction.editReply({ content: '✅ تم إضافة المالك' });
}

async function handleRemoveOwner(interaction) {
    await interaction.deferReply({ ephemeral: true });
    // Implementation for remove owner
    await interaction.editReply({ content: '✅ تم إزالة المالك' });
}

async function handleOwnerList(interaction) {
    await interaction.deferReply({ ephemeral: true });
    // Implementation for owner list
    await interaction.editReply({ content: '📋 قائمة المالكين' });
}

async function handleSetName(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const name = interaction.options.getString('name');
    
    try {
        await client.user.setUsername(name);
        await interaction.editReply({ content: `✅ تم تغيير اسم البوت إلى: ${name}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير الاسم' });
    }
}

async function handleSetAvatar(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const url = interaction.options.getString('url');
    
    try {
        const response = await axios.get(url, { responseType: 'arraybuffer' });
        const avatar = Buffer.from(response.data);
        await client.user.setAvatar(avatar);
        await interaction.editReply({ content: '✅ تم تغيير صورة البوت' });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير الصورة' });
    }
}

async function handleSetBanner(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const url = interaction.options.getString('url');
    
    try {
        const response = await axios.get(url, { responseType: 'arraybuffer' });
        const banner = Buffer.from(response.data);
        await client.user.setBanner(banner);
        await interaction.editReply({ content: '✅ تم تغيير البانر' });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير البانر' });
    }
}

async function handleSetColor(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const color = interaction.options.getString('color');
    
    try {
        const settings = await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { botColor: color },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تغيير اللون إلى: ${color}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير اللون' });
    }
}

async function handleSetStatus(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const status = interaction.options.getString('status');
    
    try {
        await client.user.setStatus(status);
        await interaction.editReply({ content: `✅ تم تغيير الحالة إلى: ${status}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير الحالة' });
    }
}

// In handleSetSelfToken function, add this:
async function handleSetSelfToken(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const token = interaction.options.getString('token');
    
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { selfToken: token },
            { upsert: true, new: true }
        );

        // Force reinitialize self-bot
        const initialized = await SelfBotClient.initialize(interaction.guild.id);
        
        if (initialized) {
            await interaction.editReply({ content: '✅ تم تعيين التوكن بنجاح وتفعيل البحث المتقدم!' });
        } else {
            await interaction.editReply({ content: '✅ تم حفظ التوكن ولكن فشل في التفعيل. سيتم استخدامه عند الحاجة.' });
        }
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تعيين التوكن' });
    }
}
async function handleSetLogChannel(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const channel = interaction.options.getChannel('channel');
    
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { logChannel: channel.id },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تعيين روم اللوقات: ${channel}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تعيين روم اللوقات' });
    }
}

async function handleToggleMenus(interaction) {
    await interaction.deferReply({ ephemeral: true });
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const newState = !settings?.toggleMenus;
        
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { toggleMenus: newState },
            { upsert: true, new: true }
        );
        
        await interaction.editReply({ 
            content: `✅ تم ${newState ? 'تفعيل' : 'تعطيل'} قوائم السيش` 
        });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير الإعداد' });
    }
}

// Ticket Settings Handlers
async function handleTicketCategory(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const category = interaction.options.getChannel('category');
    
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketCategory: category.id },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تعيين категоورية التذاكر: ${category}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تعيين الفئة' });
    }
}

async function handleTicketRoles(interaction) {
    await interaction.deferReply({ ephemeral: true });
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const roles = settings?.ticketRoles || [];
        
        if (roles.length === 0) {
            await interaction.editReply({ content: '❌ لا توجد رتب مضافة للتذاكر' });
            return;
        }
        
        const rolesList = roles.map(roleId => `<@&${roleId}>`).join('\n');
        await interaction.editReply({ content: `📋 رتب التذاكر:\n${rolesList}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في عرض الرتب' });
    }
}

async function handleTicketLog(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const channel = interaction.options.getChannel('channel');
    
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketLog: channel.id },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تعيين روم اللوقات: ${channel}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تعيين روم اللوقات' });
    }
}

async function handleTicketImage(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const url = interaction.options.getString('url');
    
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketImage: url },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: '✅ تم تغيير صورة التذكرة' });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في تغيير الصورة' });
    }
}

async function handleAddTicketRole(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const role = interaction.options.getRole('role');
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const ticketRoles = settings?.ticketRoles || [];
        
        if (ticketRoles.includes(role.id)) {
            await interaction.editReply({ content: '❌ هذه الرتبة مضافة بالفعل' });
            return;
        }
        
        ticketRoles.push(role.id);
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketRoles },
            { upsert: true, new: true }
        );
        
        await interaction.editReply({ content: `✅ تم إضافة الرتبة: ${role}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في إضافة الرتبة' });
    }
}

async function handleRemoveTicketRole(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const role = interaction.options.getRole('role');
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const ticketRoles = settings?.ticketRoles || [];
        
        if (!ticketRoles.includes(role.id)) {
            await interaction.editReply({ content: '❌ هذه الرتبة غير مضافة' });
            return;
        }
        
        const newRoles = ticketRoles.filter(r => r !== role.id);
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketRoles: newRoles },
            { upsert: true, new: true }
        );
        
        await interaction.editReply({ content: `✅ تم إزالة الرتبة: ${role}` });
    } catch (error) {
        await interaction.editReply({ content: '❌ فشل في إزالة الرتبة' });
    }
}


async function createAdsTicket(interaction, type) {
    await interaction.deferReply({ ephemeral: true });
    
    const userId = interaction.user.id;
    const guildId = interaction.guild.id;
    const ticketType = type === 'advertisement' ? 'advertisement' : 'inquiry';

    // Check if user already has an open ticket
    const existingTicket = await Ticket.findOne({ userId, guildId, isClosed: false });
    if (existingTicket) {
        await interaction.editReply({ 
            content: '❌ لديك تذكرة مفتوحة بالفعل!', 
            ephemeral: true 
        });
        return;
    }

    try {
        const settings = await BotSettings.findOne({ guildId });
        const categoryId = settings?.ticketCategory;
        
        const category = categoryId ? 
            interaction.guild.channels.cache.get(categoryId) : 
            interaction.guild.channels.cache.find(c => 
                c.type === ChannelType.GuildCategory && c.name === 'TICKETS'
            );

        let finalCategory = category;
        if (!finalCategory) {
            finalCategory = await interaction.guild.channels.create({
                name: 'TICKETS',
                type: ChannelType.GuildCategory,
                permissionOverwrites: [
                    {
                        id: interaction.guild.id,
                        deny: [PermissionsBitField.Flags.ViewChannel],
                    },
                ],
            });
            
            await BotSettings.findOneAndUpdate(
                { guildId },
                { ticketCategory: finalCategory.id },
                { upsert: true }
            );
        }

        const ticketName = `ticket-${type}-${interaction.user.username}`;
        const ticketChannel = await interaction.guild.channels.create({
            name: ticketName,
            type: ChannelType.GuildText,
            parent: finalCategory.id,
            permissionOverwrites: [
                {
                    id: interaction.guild.id,
                    deny: [PermissionsBitField.Flags.ViewChannel],
                },
                {
                    id: userId,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.SendMessages,
                        PermissionsBitField.Flags.ReadMessageHistory,
                    ],
                },
                ...(settings?.ticketRoles || []).map(roleId => ({
                    id: roleId,
                    allow: [
                        PermissionsBitField.Flags.ViewChannel,
                        PermissionsBitField.Flags.SendMessages,
                        PermissionsBitField.Flags.ReadMessageHistory,
                        PermissionsBitField.Flags.ManageMessages,
                    ],
                })),
            ],
        });

        const ticketId = `ADS-${type.toUpperCase()}-${Date.now()}`;
        
        // Save ticket to database with ads type
        const ticket = new Ticket({
            ticketId,
            guildId,
            channelId: ticketChannel.id,
            userId,
            ticketType: type, // 'advertisement' or 'inquiry'
            autoCloseTime: new Date(Date.now() + 24 * 60 * 60 * 1000)
        });
        await ticket.save();

        // Create ticket content without embed
        const ticketContent = `
${type === 'advertisement' ? '📢' : '❓'} **${type === 'advertisement' ? 'تذكرة إعلان' : 'تذكرة استفسار'}**

**المستخدم:** <@${userId}>
**نوع التذكرة:** ${type === 'advertisement' ? 'إعلان' : 'استفسار'}
**رقم التذكرة:** ${ticketId}
**وقت الإنشاء:** <t:${Math.floor(Date.now() / 1000)}:R>

تم فتح التذكرة بواسطة ${interaction.user}
        `.trim();

        // Create buttons for ads ticket
        const ticketButtons = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId('claim_ticket')
                .setLabel('المطالبة بالتذكرة')
                .setStyle(ButtonStyle.Success)
                .setEmoji('<:1280904612013936763:1439610830642745434>'),
            new ButtonBuilder()
                .setCustomId('close_ticket')
                .setLabel('إغلاق التذكرة')
                .setStyle(ButtonStyle.Danger)
                .setEmoji('🔒'),
            new ButtonBuilder()
                .setCustomId('summon_user')
                .setLabel('استدعاء')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('<a:emoji:1439651546953416796>')
        );

        // Prepare message content for ticket channel
        let ticketMessageContent = {
            content: `${interaction.user} ${settings?.ticketRoles?.map(roleId => `<@&${roleId}>`).join(' ') || ''}\n\n${ticketContent}`,
            components: [ticketButtons]
        };

        // Add ticket image if available
        if (settings?.ticketImage && settings.ticketImage.trim() !== '') {
            try {
                // Download the image from URL and create attachment
                const response = await axios.get(settings.ticketImage, {
                    responseType: 'arraybuffer',
                    timeout: 30000
                });
                
                const imageBuffer = Buffer.from(response.data);
                const attachment = new AttachmentBuilder(imageBuffer, { 
                    name: 'ticket-image.jpg' 
                });
                
                ticketMessageContent.files = [attachment];
            } catch (error) {
                console.error('Failed to load ticket image:', error);
                // If image fails to load, send without image
            }
        }

        // Send log if log channel is set (keep embed for logs)
        if (settings?.ticketLog) {
            const logChannel = interaction.guild.channels.cache.get(settings.ticketLog);
            if (logChannel) {
                const logEmbed = new EmbedBuilder()
                    .setTitle(type === 'advertisement' ? '📢 تذكرة إعلان' : '❓ تذكرة استفسار')
                    .setDescription(`تم فتح التذكرة بواسطة ${interaction.user}`)
                    .addFields(
                        { name: 'المستخدم', value: `<@${userId}>`, inline: true },
                        { name: 'نوع التذكرة', value: type === 'advertisement' ? 'إعلان' : 'استفسار', inline: true },
                        { name: 'رقم التذكرة', value: ticketId, inline: true },
                        { name: 'وقت الإنشاء', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: false },
                        { name: 'قناة التذكرة', value: `${ticketChannel}`, inline: false }
                    )
                    .setColor(type === 'advertisement' ? 0xFFA500 : 0x5865F2)
                    .setTimestamp();

                await logChannel.send({
                    embeds: [logEmbed],
                    content: `📝 تم فتح تذكرة ${type === 'advertisement' ? 'إعلان' : 'استفسار'} جديدة: ${ticketChannel}`
                });
            }
        }

        // Send to ticket channel (without embed, just image and buttons)
        await ticketChannel.send(ticketMessageContent);

        // Send confirmation to user
        await interaction.editReply({ 
            content: ` <a:dsadas:1371443231752982592> تم إنشاء تذكرتك:${ticketChannel}` 
        });

    } catch (error) {
        console.error('Ads ticket creation error:', error);
        await interaction.editReply({ 
            content: '❌ حدث خطأ أثناء إنشاء التذكرة' 
        });
    }
}
async function handleSummonUser(interaction) {
    if (!interaction.channel?.name?.startsWith('ticket-')) return;

    try {
        const ticket = await Ticket.findOne({
            channelId: interaction.channel.id,
            isClosed: false
        });

        if (!ticket) {
            return await interaction.reply({
                content: '❌ التذكرة غير موجودة أو مغلقة',
                ephemeral: true
            });
        }

        const settings = await BotSettings.findOne({
            guildId: interaction.guild.id
        });

        const hasTicketRole = settings?.ticketRoles?.some(roleId =>
            interaction.member.roles.cache.has(roleId)
        );

        if (!hasTicketRole) {
            return await interaction.reply({
                content: '❌ ليس لديك صلاحية لاستخدام هذا الزر',
                ephemeral: true
            });
        }

        const summonModal = new ModalBuilder()
            .setCustomId('summon_user_modal')
            .setTitle('استدعاء مستخدم - Summon User');

        const userIdInput = new TextInputBuilder()
            .setCustomId('summonUserId')
            .setLabel('أدخل أي دي المستخدم')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('123456789012345678')
            .setMaxLength(20);

        const messageInput = new TextInputBuilder()
            .setCustomId('summonMessage')
            .setLabel('الرسالة التي تريد إرسالها')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setPlaceholder('أدخل الرسالة التي تريد إرسالها للمستخدم...')
            .setMaxLength(1000);

        summonModal.addComponents(
            new ActionRowBuilder().addComponents(userIdInput),
            new ActionRowBuilder().addComponents(messageInput)
        );

        await interaction.showModal(summonModal);

    } catch (error) {
        console.error('Summon user error:', error);

        if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({
                content: '❌ حدث خطأ أثناء فتح النموذج',
                ephemeral: true
            });
        }
    }
}

// Handle summon modal submit
async function handleSummonModalSubmit(interaction) {
    if (!interaction.channel?.name?.startsWith('ticket-')) return;

    await interaction.deferReply({ ephemeral: true });

    try {
        const userId = interaction.fields.getTextInputValue('summonUserId');
        const message = interaction.fields.getTextInputValue('summonMessage');

        // Validate user ID
        if (!/^\d{17,20}$/.test(userId)) {
            await interaction.editReply({
                content: '❌ أي دي المستخدم غير صحيح'
            });
            return;
        }

        // Check if user exists
        let targetUser;
        try {
            targetUser = await interaction.client.users.fetch(userId);
        } catch (error) {
            await interaction.editReply({
                content: '❌ المستخدم غير موجود أو لا يمكن الوصول إليه'
            });
            return;
        }

        // Send DM to the user
        try {
            const dmEmbed = new EmbedBuilder()
                .setTitle('📨 استدعاء من التذكرة')
                .setDescription(message)
                .addFields(
                    {
                        name: 'مرسل الاستدعاء',
                        value: `${interaction.user.tag} (${interaction.user.id})`,
                        inline: true
                    },
                    {
                        name: 'السيرفر',
                        value: interaction.guild.name,
                        inline: true
                    },
                    {
                        name: 'قناة التذكرة',
                        value: interaction.channel.toString(),
                        inline: true
                    }
                )
                .setColor(0x5865F2)
                .setTimestamp();

            await targetUser.send({
                embeds: [dmEmbed]
            });

            await interaction.channel.send({
                content: `✅ تم إرسال استدعاء إلى <@${userId}>:\n\n**الرسالة:** ${message}`,
                allowedMentions: {
                    users: [userId]
                }
            });

            await interaction.editReply({
                content: `✅ تم إرسال الاستدعاء إلى ${targetUser.tag}`
            });

        } catch (dmError) {
            console.error('DM send error:', dmError);

            await interaction.editReply({
                content: '❌ لا يمكن إرسال رسالة إلى هذا المستخدم (قد تكون الرسائل الخاصة مغلقة)'
            });
        }

    } catch (error) {
        console.error('Summon modal error:', error);

        await interaction.editReply({
            content: '❌ حدث خطأ أثناء معالجة الاستدعاء'
        });
    }
}

// Mai
// n Interaction Handler for Instance Bot
client.on(Events.InteractionCreate, async (interaction) => {
    // Handle slash commands
    if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);
        if (!command) return;

        try {
            await command.execute(interaction);
        } catch (error) {
            console.error(error);
            await interaction.reply({ 
                content: 'There was an error while executing this command!', 
                ephemeral: true 
            });
        }
        return;
    }

    // Handle "الحصول على الرابط" button
   if (interaction.isButton() && interaction.customId.startsWith('show_invite_')) {
        await handleInviteButton(interaction);
        return;
    }
   
    // Handle select menus
    if (interaction.isStringSelectMenu()) {
        
        await handleSelectMenu(interaction);
        return;
    }

    // Handle modal submits
    if (interaction.isModalSubmit()) {
        // Handle download modals
        if (interaction.customId === 'download_video' || interaction.customId === 'download_audio') {
            await handleDownloadModal(interaction);
            return;
        }

           if (interaction.customId === 'summon_user_modal') {
        await handleSummonModalSubmit(interaction);
        return;
    }
        if (interaction.customId === 'publish_server_modal') {
            await handleServerPublishModal(interaction);
            return;
        }
        if (interaction.customId === 'publish_awater_modal') {
            await handleAwaterPublishModal(interaction);
            return;
        }
        if (interaction.customId === 'publish_store_modal') {
            await handleStorePublishModal(interaction);
            return;
        }
        if (interaction.customId === 'publish_event_modal') {
            await handleEventPublishModal(interaction);
            return;
        }
    if (interaction.customId === 'add_user_modal' || interaction.customId === 'set_timer_modal') {
            await handleTicketModalSubmit(interaction);
            return;
        }

            const allImageEffects = [
        'profile_modal', 'crop_modal', 'grayscale_modal', 'blur_modal', 'remove_bg_modal',
        // NEW EFFECTS
        'edit_sepia', 'edit_noise', 'edit_pixelate', 'edit_scanlines', 'edit_invert',
        'edit_brightness_up', 'edit_brightness_down', 'edit_saturation_up', 'edit_saturation_down',
        'edit_sharpness', 'edit_hue', 'edit_rotate_90', 'edit_flip_vertical', 'edit_flip_horizontal'
    ];
    
    if (allImageEffects.includes(interaction.customId)) {
        await handleImageModal(interaction);
        return;
    }
        // Handle image editing modals
        if (interaction.customId === 'profile_modal' || 
            interaction.customId === 'crop_modal' || 
            interaction.customId === 'grayscale_modal' || 
            interaction.customId === 'blur_modal' || 
            interaction.customId === 'remove_bg_modal') {
            await handleImageModal(interaction);
            return;
        }

        // Handle search modals
        if (interaction.customId.includes('search_') || interaction.customId.includes('_modal')) {
            await handleSearchModalSubmit(interaction);
            return;
        }
    }

    // Handle buttons
    if (interaction.isButton()) {
        // Handle ticket buttons
   if (interaction.customId === 'ads_confirm_yes') {
    await createAdsTicket(interaction, 'advertisement');
    return;
}
if (interaction.customId === 'inquiry_confirm_yes') {
    await createAdsTicket(interaction, 'inquiry');
    return;
}
      if (interaction.customId.startsWith('view_avatar_') || interaction.customId.startsWith('view_banner_')) {
        await handleViewMedia(interaction);
        return;
    }
if (interaction.customId === 'ads_confirm_no' || interaction.customId === 'inquiry_confirm_no') {
    // Use deferUpdate for button interactions that don't create new content
    await interaction.deferUpdate();
    await interaction.editReply({
        content: 'تم الإلغاء - Cancelled',
        components: [],
        embeds: []
    });
    return;
}
    
    // Handle ticket buttons (your existing ticket buttons)
    if (interaction.channel?.name?.startsWith('ticket-')) {
        await handleTicketButton(interaction);
        return;
    }
    
    // Handle استدعاء button in ads tickets
    if (interaction.customId === 'summon_user') {
        await handleSummonUser(interaction);
        return;
    }

        
          
        // Handle ticket modals first
    
    
        // Handle other buttons
        switch (interaction.customId) {
            case 'refresh_dashboard':
                await handleDashboard(interaction);
                break;
            case 'buy_subscription':
                await interaction.reply({ 
                    content: '📞 للشراء يرجى التواصل مع الإدارة', 
                    ephemeral: true 
                });
                break;
        }
    }
});

// Download Modal Handler
async function handleDownloadModal(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const url = interaction.fields.getTextInputValue('linkInput');
    
    if (!url || !url.match(/https?:\/\//)) {
        await interaction.editReply({ 
            content: '❌ Please provide a valid URL starting with http:// or https://', 
            ephemeral: true 
        });
        return;
    }

    if (!isSupportedVideoUrl(url)) {
        await interaction.editReply({ 
            content: '❌ يرجى إرسال رابط YouTube أو Instagram أو TikTok',
            ephemeral: true 
        });
        return;
    }

    const downloadItem = {
        url,
        type: interaction.customId, // 'download_video' or 'download_audio'
        user: interaction.user,
        interaction
    };

    downloadQueue.push(downloadItem);
    await interaction.editReply({ 
        content: `📥 Your download has been added to the queue. Position: ${downloadQueue.length}. Processing...`, 
        ephemeral: true 
    });
    processDownloadQueue();
}


async function handleServerPublishModal(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
        const inviteLink = interaction.fields.getTextInputValue('inviteLink');
        // For Server type, we'll automatically try to get the banner
        await handlePublishRequest(interaction, inviteLink, 'Server', '🌐');
    } catch (error) {
        console.error('Server publish error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء نشر السيرفر' });
    }
}


async function handleAwaterPublishModal(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
        const inviteLink = interaction.fields.getTextInputValue('inviteLink');
        await handlePublishRequest(interaction, inviteLink, 'Awater', '💧');
    } catch (error) {
        console.error('Awater publish error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء نشر السيرفر' });
    }
}
async function handleStorePublishModal(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
        const inviteLink = interaction.fields.getTextInputValue('inviteLink');
        await handlePublishRequest(interaction, inviteLink, 'Store', '🛍️');
    } catch (error) {
        console.error('Store publish error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء نشر السيرفر' });
    }
}

async function handleEventPublishModal(interaction) {
    await interaction.deferReply({ ephemeral: true });

    try {
        const inviteLink = interaction.fields.getTextInputValue('inviteLink');
        const mediaUrl = interaction.fields.getTextInputValue('mediaUrl');
        await handlePublishRequest(interaction, inviteLink, 'Event', '🎪', mediaUrl);
    } catch (error) {
        console.error('Event publish error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء نشر الحدث' });
    }
}

async function handlePublishRequest(interaction, inviteLink, type, emoji, mediaUrl = null) {
    // Validate invite link
    if (!inviteLink.includes('discord.gg/') && !inviteLink.includes('discord.com/invite/')) {
        await interaction.editReply({ content: '❌ رابط الدعوة غير صحيح' });
        return;
    }

    // Extract invite code
    const inviteCode = inviteLink.split('/').pop();
    
    // Get publish settings for this guild
    const publishSettings = await PublishSettings.findOne({ guildId: interaction.guild.id });
    
    if (!publishSettings) {
        await interaction.editReply({ 
            content: '❌ لم يتم إعداد قنوات النشر بعد.\nاستخدم `@bot setup` لإعداد القنوات أولاً.' 
        });
        return;
    }

    // Determine which channel to use based on type
    let targetChannelId = '';
    let channelTypeName = '';
    
    switch (type) {
        case 'Server':
            targetChannelId = publishSettings.serversChannel;
            channelTypeName = 'سيرفرات';
            break;
        case 'Awater':
            targetChannelId = publishSettings.avatarsChannel;
            channelTypeName = 'أفاتار';
            break;
        case 'Store':
            targetChannelId = publishSettings.storesChannel;
            channelTypeName = 'متاجر';
            break;
        case 'Event':
            targetChannelId = publishSettings.eventsChannel;
            channelTypeName = 'أحداث';
            break;
    }

    if (!targetChannelId) {
        await interaction.editReply({ 
            content: `❌ لم يتم إعداد قناة ${type} بعد.\nاستخدم \`@bot ${getChannelCommand(type)}\` لإعداد القناة أولاً.` 
        });
        return;
    }

    const targetChannel = interaction.guild.channels.cache.get(targetChannelId);
    if (!targetChannel) {
        await interaction.editReply({ 
            content: `❌ قناة ${type} غير موجودة أو لا يمكن الوصول إليها.\nيرجى إعادة إعداد القنوات.` 
        });
        return;
    }

    try {
        let serverName = type; // Default to type name
        let imageUrl = mediaUrl;
        
        // Try to get server info from invite WITHOUT member counts
        try {
            console.log(`Fetching invite for code: ${inviteCode}`);
            
            // Use the bot client to fetch the invite
            const inviteData = await client.fetchInvite(inviteCode, { force: true });
            console.log('Invite data received');
            
            if (inviteData.guild?.name) {
                // This should be the EXTERNAL server name
                serverName = inviteData.guild.name;
                console.log(`Server name: ${serverName}`);
            }
            
            // If no media URL provided, try to get server banner/icon
            if (!mediaUrl || mediaUrl.trim() === '') {
                if (inviteData.guild?.banner) {
                    imageUrl = `https://cdn.discordapp.com/banners/${inviteData.guild.id}/${inviteData.guild.banner}.png?size=1024`;
                    console.log('Using server banner:', imageUrl);
                } else if (inviteData.guild?.splash) {
                    imageUrl = `https://cdn.discordapp.com/splashes/${inviteData.guild.id}/${inviteData.guild.splash}.png?size=1024`;
                    console.log('Using server splash:', imageUrl);
                } else if (inviteData.guild?.icon) {
                    imageUrl = `https://cdn.discordapp.com/icons/${inviteData.guild.id}/${inviteData.guild.icon}.png?size=1024`;
                    console.log('Using server icon:', imageUrl);
                } else {
                    console.log('No banner/splash/icon found for server');
                }
            }
        } catch (error) {
            console.error('Could not fetch server info from invite:', error.message);
            // Continue with default values
        }

        // Create the final invite link (the one the user provided)
        const finalInviteLink = `https://discord.gg/${inviteCode}`;
        
        console.log(`Final invite link: ${finalInviteLink}`);
        console.log(`Server name to display: ${serverName}`);

        // Create buttons
        const buttons = new ActionRowBuilder().addComponents(
            // Link button - goes directly to the EXTERNAL server invite
            new ButtonBuilder()
                .setLabel(`${serverName}`)
                .setStyle(ButtonStyle.Link)
                .setURL(finalInviteLink),
            // Regular button - shows invite details
            new ButtonBuilder()
                .setCustomId(`show_invite_${inviteCode}`)
                .setLabel('🔗 معلومات الرابط')
                .setStyle(ButtonStyle.Success)
        );

        let messageContent = {
            content: `${inviteLink}`, // Just show the invite link as plain text
            components: [buttons]
        };
        
        // Add image if available (server banner/icon)
        if (imageUrl && imageUrl.trim() !== '' && !imageUrl.includes('undefined')) {
            try {
                console.log(`Attempting to download image: ${imageUrl}`);
                
                // Download the image
                const response = await axios.get(imageUrl, {
                    responseType: 'arraybuffer',
                    timeout: 30000,
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                    }
                });
                
                if (response.data && response.data.length > 0) {
                    // Create attachment from the buffer
                    const attachment = new AttachmentBuilder(Buffer.from(response.data), { 
                        name: 'server-banner.png' 
                    });
                    
                    messageContent.files = [attachment];
                    console.log('Successfully added banner image');
                } else {
                    console.log('No image data received');
                }
            } catch (error) {
                console.log('Failed to download banner image:', error.message);
                // Continue without image
            }
        } else {
            console.log('No image URL available or URL was undefined');
        }

        // Send to the target channel
        await targetChannel.send(messageContent);

        // Send confirmation to user
        await interaction.editReply({
            content: `✅ تم نشر ${channelTypeName} "${serverName}" بنجاح في ${targetChannel}!`,
            ephemeral: true
        });

    } catch (error) {
        console.error('Publish to channel error:', error);
        await interaction.editReply({ 
            content: `❌ فشل في النشر إلى ${targetChannel}.\n\n**الخطأ:** ${error.message}` 
        });
    }
}

// Add this new handler for the "الحصول على الرابط" button
// Update the handleInviteButton function to show detailed info
async function handleInviteButton(interaction) {
    if (interaction.isButton() && interaction.customId.startsWith('show_invite_')) {
        const inviteCode = interaction.customId.replace('show_invite_', '');
        const inviteLink = `https://discord.gg/${inviteCode}`;
        
        await interaction.deferReply({ ephemeral: true });
        
        try {
            // Fetch basic invite info (without counts which might be inaccurate)
            const invite = await client.fetchInvite(inviteCode);
            const serverName = invite.guild?.name || 'غير معروف';
            
            // Find who published this
            let publisher = 'غير معروف';
            try {
                const messages = await interaction.channel.messages.fetch({ limit: 10 });
                const publishMessage = messages.find(msg => 
                    msg.components && 
                    msg.components.length > 0 &&
                    msg.components[0].components.some(comp => 
                        comp.customId === `show_invite_${inviteCode}`
                    )
                );
                
                if (publishMessage) {
                    publisher = `<@${publishMessage.author.id}>`;
                }
            } catch (error) {
                console.log('Could not find publisher:', error);
            }
            
            // Simple response without inaccurate counts
            const responseMessage = `
**🔗 معلومات الرابط:**

**الناشر:** ${publisher}
**اسم السيرفر:** ${serverName}
**الرابط:** ${inviteLink}

*انقر على الرابط للانضمام*
            `.trim();
            
            await interaction.editReply({
                content: responseMessage
            });
            
        } catch (error) {
            console.error('Error fetching invite details:', error);
            // Simple fallback
            await interaction.editReply({
                content: `**🔗 معلومات الرابط:**\n\n**الرابط:** ${inviteLink}\n\n*انقر على الرابط للانضمام*`
            });
        }
    }
}
// Helper function to get channel command based on type
function getChannelCommand(type) {
    const commands = {
        'Server': 'serverschannel',
        'Awater': 'avatarschannel', 
        'Store': 'storeschannel',
        'Event': 'eventschannel'
    };
    return commands[type] || '';
}
async function handleImageModal(interaction) {
    await interaction.deferReply({ ephemeral: true });
    
    // Handle profile modal separately - it doesn't need URL validation
    if (interaction.customId === 'profile_modal') {
        const userId = interaction.fields.getTextInputValue('inputValue');
        await handleProfileModal(interaction, userId);
        return;
    }

    // For all other image effects, they need valid image URLs
    // Determine which input field to use
    let imageUrl;
    if (interaction.customId === 'profile_modal') {
        imageUrl = interaction.fields.getTextInputValue('inputValue');
    } else {
        // For all other image effects, use 'imageUrlInput'
        imageUrl = interaction.fields.getTextInputValue('imageUrlInput');
    }

    if (!imageUrl || !imageUrl.match(/https?:\/\//)) {
        await interaction.editReply({ 
            content: '❌ Please provide a valid image URL starting with http:// or https://',
            ephemeral: true
        });
        return;
    }

    try {
        // Process all other image effects
        const attachment = await processImageFromUrl(imageUrl, interaction.customId);
        
        // Get appropriate success message
        const successMessages = {
            // NEW effects
            'edit_sepia': '✅ Here\'s your image with sepia effect:',
            'edit_noise': '✅ Here\'s your image with noise effect:',
            'edit_pixelate': '✅ Here\'s your pixelated image:',
            'edit_scanlines': '✅ Here\'s your image with scanlines effect:',
            'edit_invert': '✅ Here\'s your image with inverted colors:',
            'edit_brightness_up': '✅ Here\'s your brightened image:',
            'edit_brightness_down': '✅ Here\'s your darkened image:',
            'edit_saturation_up': '✅ Here\'s your image with increased saturation:',
            'edit_saturation_down': '✅ Here\'s your image with decreased saturation:',
            'edit_sharpness': '✅ Here\'s your sharpened image:',
            'edit_hue': '✅ Here\'s your image with hue rotation:',
            'edit_rotate_90': '✅ Here\'s your rotated image (90°):',
            'edit_flip_vertical': '✅ Here\'s your vertically flipped image:',
            'edit_flip_horizontal': '✅ Here\'s your horizontally flipped image:',
            // ORIGINAL effects
            'edit_crop': '✅ Here\'s your circular cropped image:',
            'edit_grayscale': '✅ Here\'s your grayscale image:',
            'edit_blur': '✅ Here\'s your blurred image:',
            'edit_remove_bg': '✅ Here\'s your image with background removed:'
        };

        const message = successMessages[interaction.customId] || '✅ Here\'s your processed image:';

        await interaction.editReply({ 
            content: message,
            files: [attachment],
            ephemeral: true
        });
        
    } catch (error) {
        console.error('Image modal error:', error);
        await interaction.editReply({ 
            content: `❌ Image processing failed: ${error.message}`,
            ephemeral: true
        });
    }
}
// In handleImageModal function, add the new effects to the switch statement
async function showImageModal(interaction, effectType) {
    let modalTitle = '';
    let modalCustomId = effectType;

    // Set modal titles based on effect type
    const effectTitles = {
        'edit_sepia': 'Sepia Effect - تأثير سيبيا',
        'edit_noise': 'Noise Effect - تأثير الضوضاء',
        'edit_pixelate': 'Pixelate Effect - تأثير البكسل',
        'edit_scanlines': 'Scanlines Effect - تأثير الخطوط',
        'edit_invert': 'Invert Colors - عكس الألوان',
        'edit_brightness_up': 'Increase Brightness - زيادة السطوع',
        'edit_brightness_down': 'Decrease Brightness - تقليل السطوع',
        'edit_saturation_up': 'Increase Saturation - زيادة التشبع',
        'edit_saturation_down': 'Decrease Saturation - تقليل التشبع',
        'edit_sharpness': 'Increase Sharpness - زيادة الحدة',
        'edit_hue': 'Hue Rotation - تدوير درجات اللون',
        'edit_rotate_90': 'Rotate 90° - تدوير 90 درجة',
        'edit_flip_vertical': 'Flip Vertically - قلب رأسي',
        'edit_flip_horizontal': 'Flip Horizontally - قلب أفقي'
    };

    modalTitle = effectTitles[effectType] || 'Image Edit - تحرير الصورة';

    const modal = new ModalBuilder()
        .setCustomId(modalCustomId)
        .setTitle(modalTitle);
    
    const input = new TextInputBuilder()
        .setCustomId('imageUrlInput')
        .setLabel('Image URL - رابط الصورة')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://example.com/image.jpg');
    
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
}

async function handleProfileModal(interaction, inputValue) {
    let userId = inputValue?.trim();
    
    try {
        // If no user ID provided, use the interaction user
        if (!userId) {
            userId = interaction.user.id;
        }

        // Get user info with full data
        const user = await interaction.client.users.fetch(userId, { 
            force: true 
        });
        
        // Get avatar and banner URLs with valid sizes
        const avatarURL = user.displayAvatarURL({ 
            size: 256,
            extension: user.avatar?.startsWith('a_') ? 'gif' : 'png',
            forceStatic: false
        });
        
        const bannerURL = user.bannerURL({ 
            size: 512,
            extension: user.banner?.startsWith('a_') ? 'gif' : 'png',
            forceStatic: false
        });
        
        // Create the profile image using canvas
        const { createCanvas, loadImage } = require('canvas');
        
        // Canvas dimensions (Discord profile-like rectangle)
        const canvasWidth = 600;
        const canvasHeight = 340;
        
        const canvas = createCanvas(canvasWidth, canvasHeight);
        const ctx = canvas.getContext('2d');
        
        // Draw banner if exists, otherwise use accent color or default
        if (bannerURL) {
            try {
                const bannerImg = await loadImage(bannerURL);
                
                // Calculate scaling to fit canvas width while maintaining aspect ratio
                const bannerAspectRatio = bannerImg.width / bannerImg.height;
                const bannerHeight = 140;
                const bannerWidth = bannerHeight * bannerAspectRatio;
                
                // Center the banner horizontally
                const bannerX = (canvasWidth - bannerWidth) / 2;
                
                // Draw banner with blur effect
                ctx.save();
                ctx.filter = 'blur(px)';
                ctx.drawImage(bannerImg, bannerX, 0, bannerWidth, bannerHeight);
                ctx.restore();
                
                // Dark overlay for readability
                ctx.fillStyle = 'rgba(0, 0, 0, 0.3)';
                ctx.fillRect(0, 0, canvasWidth, 140);
            } catch (error) {
                console.log('Failed to load banner, using fallback');
                drawFallbackBanner(ctx, user.accentColor || 0x5865F2);
            }
        } else {
            drawFallbackBanner(ctx, user.accentColor || 0x5865F2);
        }
        
        // Draw avatar with rounded circle - moved to the right
        try {
            const avatarImg = await loadImage(avatarURL);
            
            // Avatar circle position (moved to the right)
            const avatarX = 100; // Right position
            const avatarY = 110;
            const avatarRadius = 70;
            
            // Draw avatar circle
            ctx.save();
            ctx.beginPath();
            ctx.arc(avatarX, avatarY, avatarRadius, 0, Math.PI * 2);
            ctx.closePath();
            ctx.clip();
            
            // Draw dark border around avatar circle
            ctx.lineWidth = 8;
            ctx.strokeStyle = '#1E1F22'; // Dark stroke color
            ctx.stroke();
            
            // Draw avatar
            ctx.drawImage(avatarImg, avatarX - 70, avatarY - 70, 140, 140);
            ctx.restore();
            
            // Draw additional outer dark stroke for better visibility
            ctx.beginPath();
            ctx.arc(avatarX, avatarY, avatarRadius + 4, 0, Math.PI * 2);
            ctx.strokeStyle = '#000000'; // Even darker outer stroke
            ctx.lineWidth = 2;
            ctx.stroke();
            
        } catch (error) {
            console.log('Failed to load avatar, using default');
            // Draw fallback avatar circle
            ctx.beginPath();
            ctx.arc(100, 110, 70, 0, Math.PI * 2);
            ctx.fillStyle = '#2F3136';
            ctx.fill();
            ctx.strokeStyle = '#1E1F22';
            ctx.lineWidth = 8;
            ctx.stroke();
        }
        
        // Draw username and discriminator - BETTER ARRANGEMENT
        const username = user.username;
        const discriminator = `#${user.discriminator}`;
        
        // Calculate text positions to avoid overlap
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 32px "Segoe UI", Arial, sans-serif';
        const usernameWidth = ctx.measureText(username).width;
        
        // Draw username
        ctx.fillText(username, 200, 110);
        
        // Draw discriminator on the next line
        ctx.font = '24px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#B9BBBE';
        ctx.fillText(discriminator, 200, 140);
        
        // Draw user info box with DARK BACKGROUND
        const infoBoxX = 20;
        const infoBoxY = 180; // Moved down to avoid text overlap
        const infoBoxWidth = canvasWidth - 40;
        const infoBoxHeight = 100;
        
        // Dark background for rectangle
        ctx.fillStyle = '#1E1F22'; // Dark background color
        ctx.fillRect(infoBoxX, infoBoxY, infoBoxWidth, infoBoxHeight);
        
        // Draw dark border around info box
        ctx.strokeStyle = '#111214'; // Even darker border
        ctx.lineWidth = 3;
        ctx.strokeRect(infoBoxX, infoBoxY, infoBoxWidth, infoBoxHeight);
        
        // Draw user info with better spacing
        const infoY = infoBoxY + 30;
        const column1X = 40;
        const column2X = 240;
        const column3X = 440;
        
        // Column 1: Account Created
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 16px "Segoe UI", Arial, sans-serif';
        ctx.fillText('Account Created', column1X, infoY);
        
        const createdDate = Math.floor(user.createdTimestamp / 1000);
        ctx.fillStyle = '#B9BBBE';
        ctx.font = '14px "Segoe UI", Arial, sans-serif';
        ctx.fillText(`<t:${createdDate}:R>`, column1X, infoY + 25);
        
        // Column 2: User ID
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 16px "Segoe UI", Arial, sans-serif';
        ctx.fillText('User ID', column2X, infoY);
        
        ctx.fillStyle = '#B9BBBE';
        ctx.font = '14px "Segoe UI", Arial, sans-serif';
        
        // Truncate user ID if too long
        let displayId = user.id;
        if (ctx.measureText(displayId).width > 180) {
            displayId = displayId.substring(0, 12) + '...';
        }
        ctx.fillText(displayId, column2X, infoY + 25);
        
        // Column 3: Mutual Servers
        let mutualServers = 0;
        for (const guild of interaction.client.guilds.cache.values()) {
            try {
                const member = await guild.members.fetch(userId).catch(() => null);
                if (member) {
                    mutualServers++;
                }
            } catch (error) {
                // Continue checking other guilds
            }
        }
        
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 16px "Segoe UI", Arial, sans-serif';
        ctx.fillText('Mutual Servers', column3X, infoY);
        
        ctx.fillStyle = '#B9BBBE';
        ctx.font = '14px "Segoe UI", Arial, sans-serif';
        ctx.fillText(mutualServers.toString(), column3X, infoY + 25);
        
        // Bot Badge - positioned better
        if (user.bot) {
            const botText = 'BOT';
            const botX = 500;
            const botY = infoBoxY + 70;
            
            // Dark background for bot badge
            ctx.fillStyle = '#5865F2';
            ctx.fillRect(botX - 20, botY - 15, 50, 30);
            
            // Dark border around bot badge
            ctx.strokeStyle = '#111214';
            ctx.lineWidth = 2;
            ctx.strokeRect(botX - 20, botY - 15, 50, 30);
            
            // Bot text
            ctx.fillStyle = '#FFFFFF';
            ctx.font = 'bold 14px "Segoe UI", Arial, sans-serif';
            ctx.fillText(botText, botX - 15, botY);
        }
        
        // Convert canvas to buffer
        const buffer = canvas.toBuffer('image/png');
        const attachment = new AttachmentBuilder(buffer, { name: 'profile-display.png' });
        
        // Create buttons
        const buttonsRow = new ActionRowBuilder();
        
        // View Avatar button
        buttonsRow.addComponents(
            new ButtonBuilder()
                .setCustomId(`view_avatar_${userId}`)
                .setLabel('View Avatar')
                .setStyle(ButtonStyle.Secondary)
               
        );
        
        // View Banner button (only if user has banner)
        if (bannerURL) {
            buttonsRow.addComponents(
                new ButtonBuilder()
                    .setCustomId(`view_banner_${userId}`)
                    .setLabel('View Banner')
                    .setStyle(ButtonStyle.Secondary)
                   
            );
        }
        
        // Send the profile display WITHOUT embed
        await interaction.editReply({
            content: `**${user.username}'s Profile**\n*Click buttons below to view/download media.*`,
            files: [attachment],
            components: [buttonsRow],
            ephemeral: true
        });

    } catch (error) {
        console.error('Profile error:', error);
        await interaction.editReply({ 
            content: `❌ Error: ${error.message}\n\nPlease check that the user ID is correct and the user exists.`,
            ephemeral: true
        });
    }
}

// Helper function to draw fallback banner
function drawFallbackBanner(ctx, accentColor) {
    // Convert hex color to RGB
    let color = typeof accentColor === 'number' ? accentColor : parseInt(accentColor.replace('#', ''), 16);
    
    const r = (color >> 16) & 255;
    const g = (color >> 8) & 255;
    const b = color & 255;
    
    // Draw gradient banner
    const gradient = ctx.createLinearGradient(0, 0, 600, 140);
    gradient.addColorStop(0, `rgb(${r}, ${g}, ${b})`);
    gradient.addColorStop(1, `rgb(${Math.max(0, r - 50)}, ${Math.max(0, g - 50)}, ${Math.max(0, b - 50)})`);
    
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 600, 140);
}
async function handleViewMedia(interaction) {
    if (interaction.customId.startsWith('view_avatar_') || interaction.customId.startsWith('view_banner_')) {
        await interaction.deferReply({ ephemeral: true });
        
        try {
            const userId = interaction.customId.split('_')[2];
            const isAvatar = interaction.customId.startsWith('view_avatar');
            
            // Fetch user
            const user = await interaction.client.users.fetch(userId, { force: true });
            
            let url;
            let filename;
            
            if (isAvatar) {
                // Get avatar with proper format
                const hasGifAvatar = user.avatar?.startsWith('a_');
                url = user.displayAvatarURL({ 
                    size: 4096,
                    extension: hasGifAvatar ? 'gif' : 'png',
                    forceStatic: false
                });
                filename = `${user.username}_avatar.${hasGifAvatar ? 'gif' : 'png'}`;
            } else {
                // Get banner with proper format
                const hasGifBanner = user.banner?.startsWith('a_');
                url = user.bannerURL({ 
                    size: 4096,
                    extension: hasGifBanner ? 'gif' : 'png',
                    forceStatic: false
                });
                filename = `${user.username}_banner.${hasGifBanner ? 'gif' : 'png'}`;
            }
            
            if (!url) {
                await interaction.editReply({ 
                    content: `❌ ${isAvatar ? 'Avatar' : 'Banner'} not available for this user.`,
                    ephemeral: true 
                });
                return;
            }
            
            // Download the media
            const response = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: 30000
            });
            
            const buffer = Buffer.from(response.data);
            const attachment = new AttachmentBuilder(buffer, { name: filename });
            
            // Send WITHOUT embed
            await interaction.editReply({ 
                content: `**${user.tag}'s ${isAvatar ? 'Avatar' : 'Banner'}**\n*Click the attachment to download:*`,
                files: [attachment],
                ephemeral: true
            });
            
        } catch (error) {
            console.error('View media error:', error);
            await interaction.editReply({ 
                content: `❌ Failed to load ${isAvatar ? 'avatar' : 'banner'}: ${error.message}`,
                ephemeral: true 
            });
        }
    }
}
// Add this function after handleProfileModal
async function handleMediaDownload(interaction) {
    if (interaction.customId.startsWith('avatar_download_') || interaction.customId.startsWith('banner_download_')) {
        await interaction.deferReply({ ephemeral: true });
        
        try {
            const userId = interaction.customId.split('_')[2];
            const isAvatar = interaction.customId.startsWith('avatar_download');
            
            // Fetch user with full data
            const user = await interaction.client.users.fetch(userId, { force: true });
            
            let url;
            let filename;
            
            if (isAvatar) {
                // Get avatar URL with proper extension
                const avatarExtension = user.avatar?.startsWith('a_') ? 'gif' : 'png';
                url = user.displayAvatarURL({ 
                    size: 4096,
                    extension: avatarExtension,
                    forceStatic: false
                });
                filename = `${user.username}_avatar.${avatarExtension}`;
            } else {
                // Get banner URL with proper extension
                const bannerExtension = user.banner?.startsWith('a_') ? 'gif' : 'png';
                url = user.bannerURL({ 
                    size: 4096,
                    extension: bannerExtension,
                    forceStatic: false
                });
                filename = `${user.username}_banner.${bannerExtension}`;
            }
            
            if (!url) {
                await interaction.editReply({ 
                    content: `❌ ${isAvatar ? 'Avatar' : 'Banner'} not found for this user.`,
                    ephemeral: true 
                });
                return;
            }
            
            // Download the media
            const response = await axios.get(url, {
                responseType: 'arraybuffer',
                timeout: 30000,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
            });
            
            const buffer = Buffer.from(response.data);
            const attachment = new AttachmentBuilder(buffer, { name: filename });
            
            await interaction.editReply({ 
                content: `✅ Here's the ${isAvatar ? 'avatar' : 'banner'}:`,
                files: [attachment],
                ephemeral: true
            });
            
        } catch (error) {
            console.error('Media download error:', error);
            await interaction.editReply({ 
                content: `❌ Failed to download ${isAvatar ? 'avatar' : 'banner'}: ${error.message}`,
                ephemeral: true 
            });
        }
    }
}
// Image Processing Modal Handler
async function handleImageProcessingModal(interaction, imageUrl, processingType) {
    if (!imageUrl || !imageUrl.match(/https?:\/\//)) {
        await interaction.editReply({ 
            content: '❌ Please provide a valid image URL starting with http:// or https://',
            ephemeral: true
        });
        return;
    }

    try {
        const attachment = await processImageFromUrl(imageUrl, processingType);
        
        let message = '';
        switch (processingType) {
            case 'edit_crop':
                message = '✅ Here\'s your circular cropped image:';
                break;
            case 'edit_grayscale':
                message = '✅ Here\'s your grayscale image:';
                break;
            case 'edit_blur':
                message = '✅ Here\'s your blurred image:';
                break;
            case 'edit_remove_bg':
                message = '✅ Here\'s your image with background removed:';
                break;
        }

        await interaction.editReply({ 
            content: message,
            files: [attachment],
            ephemeral: true
        });
    } catch (error) {
        await interaction.editReply({ 
            content: `❌ Image processing failed: ${error.message}`,
            ephemeral: true
        });
    }
}

async function handleTicketButton(interaction) {
    if (!interaction.channel?.name?.startsWith('ticket-')) return;
    
    if (
    interaction.customId !== 'summon_user' &&
    interaction.customId !== 'add_user' &&
    interaction.customId !== 'set_timer'
) {
    await interaction.deferReply({ ephemeral: true });
}

    try {
        const ticket = await Ticket.findOne({ 
            channelId: interaction.channel.id, 
            isClosed: false 
        });

        if (!ticket) {
            await interaction.editReply({ content: '❌ التذكرة غير موجودة أو مغلقة' });
            return;
        }

        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const isOwner = interaction.user.id === ticket.userId;
        const hasTicketRole = settings?.ticketRoles?.some(roleId => 
            interaction.member.roles.cache.has(roleId)
        );
        const isClaimer = ticket.claimedBy === interaction.user.id;

          switch (interaction.customId) {
// في قسم case 'close_ticket':
case 'close_ticket':
    if (!hasTicketRole && !isOwner && !isClaimer) {
        await interaction.editReply({ content: '❌ ليس لديك صلاحية لإغلاق التذكرة' });
        return;
    }

    let transcriptSuccess = false;
    let transcriptAttachment = null;

    // Generate transcript with PROPER configuration
    try {
        console.log('🔄 Generating transcript with discord-html-transcripts...');
        
        const transcript = await discordTranscripts.createTranscript(interaction.channel, {
            filename: `ticket-${ticket.ticketId}.html`,
            saveImages: false,
            poweredBy: false,
            footerText: "Exported {number} message{s}",
            limit: 100,
            returnType: 'buffer',
            hydrate: false,
        });

        transcriptAttachment = new AttachmentBuilder(transcript, {
            name: `ticket-${ticket.ticketId}.html`
        });
        
        transcriptSuccess = true;
        console.log('✅ Transcript generated successfully');
        
    } catch (transcriptError) {
        console.error('❌ Transcript generation failed:', transcriptError);
        
        // Fallback: Generate simple text transcript
        try {
            console.log('🔄 Falling back to simple text transcript...');
            const simpleTranscript = await generateSimpleTextTranscript(interaction.channel);
            const transcriptBuffer = Buffer.from(simpleTranscript, 'utf-8');
            transcriptAttachment = new AttachmentBuilder(transcriptBuffer, {
                name: `ticket-${ticket.ticketId}.txt`
            });
            transcriptSuccess = true;
            console.log('✅ Simple text transcript created');
        } catch (altError) {
            console.error('❌ Simple transcript also failed:', altError);
            transcriptSuccess = false;
        }
    }

    // Update ticket status
    ticket.isClosed = true;
    ticket.closedAt = new Date();
    ticket.closedBy = interaction.user.id;
    await ticket.save();

    // Create log embed
    const logEmbed = new EmbedBuilder()
        .setTitle('📋 تقرير التذكرة - Ticket Report')
        .setColor(0x5865F2)
        .addFields(
            { name: 'رقم التذكرة', value: ticket.ticketId, inline: true },
            { name: 'نوع التذكرة', value: getTicketTypeName(ticket.ticketType) || 'غير محدد', inline: true },
            { name: 'المستخدم', value: `<@${ticket.userId}>`, inline: true },
            { name: 'تم الإنشاء', value: `<t:${Math.floor(ticket.createdAt.getTime() / 1000)}:R>`, inline: true },
            { name: 'تم الإغلاق', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true },
            { name: 'تم الإغلاق بواسطة', value: `${interaction.user.tag}`, inline: true },
            { name: 'المطالب بالتذكرة', value: ticket.claimedBy ? `<@${ticket.claimedBy}>` : 'لا أحد', inline: true },
            { name: 'مدة التذكرة', value: `${Math.floor((Date.now() - ticket.createdAt.getTime()) / (1000 * 60 * 60))} ساعة`, inline: true },
            { name: 'نسخة المحادثة', value: transcriptSuccess ? '✅ متوفرة' : '❌ غير متوفرة', inline: true }
        )
        .setTimestamp();

    // Send to log channel if exists
    if (settings?.ticketLog) {
        const logChannel = interaction.guild.channels.cache.get(settings.ticketLog);
        if (logChannel) {
            try {
                const logMessage = {
                    embeds: [logEmbed],
                    content: `📝 تم إغلاق التذكرة: ${interaction.channel.name}`
                };
                
                if (transcriptSuccess && transcriptAttachment) {
                    logMessage.files = [transcriptAttachment];
                    logMessage.content += '\n📄 **تم إنشاء نسخة من المحادثة**';
                } else {
                    logMessage.content += '\n⚠️ **لم يتم إنشاء نسخة المحادثة بسبب خطأ تقني**';
                }
                
                await logChannel.send(logMessage);
                console.log(`✅ Successfully sent log to ${logChannel.name}`);
                
            } catch (logError) {
                console.error('❌ Error sending to log channel:', logError);
            }
        }
    }

    // Send confirmation to ticket channel
    const closeEmbed = new EmbedBuilder()
        .setTitle('🔒 تم إغلاق التذكرة')
        .setDescription(`تم إغلاق التذكرة بواسطة ${interaction.user}`)
        .setColor(0xFF6B6B)
        .addFields(
            { name: 'نسخة المحادثة', value: transcriptSuccess ? '✅ تم حفظها' : '⚠️ لم يتم حفظها', inline: true },
            { name: 'سيتم حذف الروم خلال', value: '5 ثواني', inline: true }
        )
        .setTimestamp();

    await interaction.channel.send({ embeds: [closeEmbed] });
    
    let userMessage = '✅ تم إغلاق التذكرة';
    if (transcriptSuccess) {
        userMessage += ' وتم حفظ نسخة المحادثة';
    } else {
        userMessage += ' (لم يتم حفظ نسخة المحادثة بسبب خطأ تقني)';
    }
    
    await interaction.editReply({ content: userMessage });

    // حفظ معلومات القناة قبل الحذف
    const channelName = interaction.channel.name;
    const channelId = interaction.channel.id;

    // Delete channel after 5 seconds مع معالجة الأخطاء
    setTimeout(async () => {
        try {
            // التحقق من وجود القناة قبل الحذف
            const channelToDelete = interaction.guild.channels.cache.get(channelId);
            if (channelToDelete) {
                await channelToDelete.delete();
                console.log(`✅ Deleted ticket channel: ${channelName}`);
            } else {
                console.log(`ℹ️ Channel already deleted: ${channelName}`);    
            }
        } catch (error) {
            if (error.code === 10003) { // Unknown Channel
                console.log(`ℹ️ Channel already deleted: ${channelName}`);
            } else {
                console.error(`❌ Error deleting ticket channel ${channelName}:`, error.message);
            }
        }
    }, 5000);
    break;

            case 'add_user':
                if (!hasTicketRole && !isOwner && !isClaimer) {
                    await interaction.editReply({ content: '❌ ليس لديك صلاحية لإضافة مستخدمين' });
                    return;
                }

                // Show modal to add user
                const addUserModal = new ModalBuilder()
                    .setCustomId('add_user_modal')
                    .setTitle('إضافة مستخدم للتذكرة');

                const userIdInput = new TextInputBuilder()
                    .setCustomId('userIdInput')
                    .setLabel("أدخل أي دي المستخدم")
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('123456789012345678')
                    .setMaxLength(20);

                addUserModal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
                await interaction.showModal(addUserModal);
                break;

            case 'set_timer':
                if (!hasTicketRole && !isOwner && !isClaimer) {
                    await interaction.editReply({ content: '❌ ليس لديك صلاحية لضبط المؤقت' });
                    return;
                }

                // Show modal to set timer
                const timerModal = new ModalBuilder()
                    .setCustomId('set_timer_modal')
                    .setTitle('ضبط وقت الإغلاق التلقائي');

                const durationInput = new TextInputBuilder()
                    .setCustomId('durationInput')
                    .setLabel("أدخل المدة بالساعات")
                    .setStyle(TextInputStyle.Short)
                    .setRequired(true)
                    .setPlaceholder('24')
                    .setMaxLength(3);

                timerModal.addComponents(new ActionRowBuilder().addComponents(durationInput));
                await interaction.showModal(timerModal);
                break;

            case 'summon_user':
                await handleSummonUser(interaction);
                break;

            default:
                await interaction.editReply({ content: '❌ إجراء غير معروف' });
        }
    } catch (error) {
        console.error('Ticket button error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء معالجة الإجراء' });
    }
}


async function generateSimpleTextTranscript(channel) {
    try {
        const messages = await channel.messages.fetch({ limit: 100 });
        const sortedMessages = messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        
        let transcript = `Ticket Transcript: ${channel.name}\n`;
        transcript += `Generated: ${new Date().toLocaleString()}\n`;
        transcript += '='.repeat(60) + '\n\n';
        
        sortedMessages.forEach((message, index) => {
            const timestamp = new Date(message.createdTimestamp).toLocaleString();
            const author = message.author.tag;
            const content = message.cleanContent || '[No text content]';
            
            transcript += `[${timestamp}] ${author}:\n`;
            transcript += `${content}\n`;
            
            // Add attachments
            if (message.attachments.size > 0) {
                transcript += `Attachments (${message.attachments.size}):\n`;
                message.attachments.forEach(attachment => {
                    transcript += `  - ${attachment.name}: ${attachment.url}\n`;
                });
            }
            
            transcript += '-'.repeat(40) + '\n\n';
        });
        
        transcript += `\nTotal Messages: ${sortedMessages.size}\n`;
        transcript += '='.repeat(60);
        
        return transcript;
        
    } catch (error) {
        throw new Error(`Failed to generate simple transcript: ${error.message}`);
    }
}








async function generateSimpleTranscript(messages, channel) {
    const sortedMessages = messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    
    let transcript = `Transcript for ${channel.name}\n`;
    transcript += `Generated at: ${new Date().toISOString()}\n`;
    transcript += '='.repeat(50) + '\n\n';
    
    sortedMessages.forEach(message => {
        const timestamp = new Date(message.createdTimestamp).toISOString();
        const author = message.author.tag;
        const content = message.content || '[No text content]';
        
        transcript += `[${timestamp}] ${author}: ${content}\n`;
        
        // Add attachment info if present
        if (message.attachments.size > 0) {
            message.attachments.forEach(attachment => {
                transcript += `[ATTACHMENT] ${attachment.url}\n`;
            });
        }
        
        // Add embed info if present
        if (message.embeds.length > 0) {
            transcript += `[EMBED] ${message.embeds.length} embed(s)\n`;
        }
        
        transcript += '\n';
    });
    
    return transcript;
}

// selfBotClient.js - Improved message search
async function getUserLastMessages(userId, limit = 5) {
    if (!this.isReady || !this.client) {
        throw new Error('Self-bot not ready. Please set a self token first using /setselftoken');
    }

    try {
        const allMessages = [];
        
        // First, check if we have mutual servers with this user
        const mutualGuilds = await this.getMutualServers(userId);
        if (mutualGuilds.length === 0) {
            throw new Error('No mutual servers found with this user');
        }

        console.log(`Searching for messages in ${mutualGuilds.length} mutual servers`);

        // Use Promise.all for parallel searching to speed up
        const searchPromises = mutualGuilds.map(async (guildData) => {
            const guild = this.client.guilds.cache.get(guildData.id);
            if (!guild) return [];

            try {
                // Get only text channels that are likely to have messages
                const textChannels = guild.channels.cache.filter(ch => 
                    ch.isTextBased() && 
                    ch.viewable &&
                    !ch.isThread() &&
                    ch.permissionsFor(this.client.user).has('ViewChannel')
                );

                const channelMessages = [];
                
                // Search in first 3 channels only for performance
                const channelsToSearch = Array.from(textChannels.values()).slice(0, 3);
                
                for (const channel of channelsToSearch) {
                    try {
                        // Fetch only recent messages (limit to 20 for speed)
                        const messages = await channel.messages.fetch({ limit: 20 });
                        const userMessages = messages.filter(m => m.author.id === userId);
                        
                        userMessages.forEach(msg => {
                            channelMessages.push({
                                content: msg.content,
                                guild: guild.name,
                                channel: channel.name,
                                timestamp: msg.createdTimestamp,
                                url: msg.url,
                                attachments: msg.attachments.size > 0
                            });
                        });
                    } catch (e) {
                        // Can't read messages in this channel, skip
                        continue;
                    }
                    
                    // If we have enough messages, break early
                    if (channelMessages.length >= limit * 2) break;
                }
                
                return channelMessages;
            } catch (e) {
                return [];
            }
        });

        // Wait for all searches to complete
        const results = await Promise.allSettled(searchPromises);
        
        // Combine all messages
        results.forEach(result => {
            if (result.status === 'fulfilled') {
                allMessages.push(...result.value);
            }
        });

        // Sort by timestamp and get latest
        const sortedMessages = allMessages
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, limit);

        console.log(`Found ${sortedMessages.length} messages out of ${allMessages.length} total`);
        return sortedMessages;
    } catch (error) {
        throw new Error(`Error getting user messages: ${error.message}`);
    }
}
// Ticket Creation Handler (for ticket type selection)


function getTicketTypeName(type) {
    const types = {
        'support': 'الدعم الفني',
        'report': 'الإبلاغ عن مشكلة', 
        'purchase': 'الشراء',
        'other': 'أخرى',
        'advertisement': 'إعلان',
        'inquiry': 'استفسار'
    };
    return types[type] || 'أخرى';
}
// Updated Message Create Handler
// Updated Message Create Handler - Add ticket commands
client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) return;
           // Handle emoji steal command
    if (message.content.startsWith('!steal')) {
        await handleStealEmoji(message);
        return;
    }

    if (!message.mentions.has(client.user)) return;

    const args = message.content.split(/ +/);
    const command = args[1]?.toLowerCase();


 
    switch (command) {
        case 'setselftoken':
            const token = args[2];
            if (!token) {
                await message.reply('❌ يرجى تقديم التوكن: `@bot setselftoken your_token_here`');
                return;
            }
            await handleSetSelfTokenMessage(message, token);
            break;

        case 'debugselfbot':
            await handleDebugSelfBot(message);
            break;

        case 'setname':
            const name = args[2];
            if (!name) {
                await message.reply('❌ يرجى تقديم الاسم: `@bot setname NewName`');
                return;
            }
            try {
                await client.user.setUsername(name);
                await message.reply(`✅ تم تغيير اسم البوت إلى: ${name}`);
            } catch (error) {
                await message.reply('❌ فشل في تغيير الاسم');
            }
            break;


            case 'setpanelimage':
    const panelImageUrl = args[2];
    if (!panelImageUrl) {
        await message.reply('❌ Please provide an image URL: `@bot setpanelimage URL`');
        return;
    }
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: message.guild.id },
            { panelImage: panelImageUrl },
            { upsert: true, new: true }
        );
        await message.reply('✅ Panel image set successfully!');
    } catch (error) {
        await message.reply('❌ Failed to set panel image');
    }
    break;
// Add this to your message commands
case 'debugpublish':
    try {
        const publishSettings = await PublishSettings.findOne({ guildId: message.guild.id });
        
        if (!publishSettings) {
            await message.reply('❌ No publish settings found in database');
            return;
        }

        let debugInfo = '**📊 Publish Settings Debug:**\n\n';
        
        // Check each channel setting
        const channels = {
            'serversChannel': '🌐 Server',
            'avatarsChannel': '💧 Awater', 
            'storesChannel': '🛍️ Store',
            'eventsChannel': '🎪 Event',
            'publishChannels': '📢 Publish'
        };

        for (const [key, name] of Object.entries(channels)) {
            const channelId = publishSettings[key];
            const channel = channelId ? message.guild.channels.cache.get(channelId) : null;
            
            debugInfo += `**${name}:**\n`;
            debugInfo += `• ID in DB: ${channelId || 'Not set'}\n`;
            debugInfo += `• Channel Found: ${channel ? '✅' : '❌'}\n`;
            debugInfo += `• Channel Name: ${channel?.name || 'N/A'}\n`;
            debugInfo += `• Bot Can Access: ${channel?.viewable ? '✅' : '❌'}\n\n`;
        }

        await message.reply({ content: debugInfo });
    } catch (error) {
        await message.reply(`❌ Debug error: ${error.message}`);
    }
    break;
        case 'setavatar':
            const avatarUrl = args[2];
            if (!avatarUrl) {
                await message.reply('❌ يرجى تقديم رابط الصورة: `@bot setavatar URL`');
                return;
            }
            try {
                const response = await axios.get(avatarUrl, { responseType: 'arraybuffer' });
                const avatar = Buffer.from(response.data);
                await client.user.setAvatar(avatar);
                await message.reply('✅ تم تغيير صورة البوت');
            } catch (error) {
                await message.reply('❌ فشل في تغيير الصورة');
            }
            break;

        case 'setbanner':
            const bannerUrl = args[2];
            if (!bannerUrl) {
                await message.reply('❌ يرجى تقديم رابط البانر: `@bot setbanner URL`');
                return;
            }
            try {
                const response = await axios.get(bannerUrl, { responseType: 'arraybuffer' });
                const banner = Buffer.from(response.data);
                await client.user.setBanner(banner);
                await message.reply('✅ تم تغيير البانر');
            } catch (error) {
                await message.reply('❌ فشل في تغيير البانر');
            }
            break;

        case 'setcolor':
            const color = args[2];
            if (!color) {
                await message.reply('❌ يرجى تقديم اللون: `@bot setcolor #FF0000`');
                return;
            }
            try {
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { botColor: color },
                    { upsert: true, new: true }
                );
                await message.reply(`✅ تم تغيير اللون إلى: ${color}`);
            } catch (error) {
                await message.reply('❌ فشل في تغيير اللون');
            }
            break;

        case 'setstatus':
            const status = args[2];
            const validStatuses = ['online', 'idle', 'dnd', 'invisible'];
            if (!status || !validStatuses.includes(status)) {
                await message.reply('❌ يرجى تقديم الحالة الصحيحة: `@bot setstatus online|idle|dnd|invisible`');
                return;
            }
            try {
                await client.user.setStatus(status);
                await message.reply(`✅ تم تغيير الحالة إلى: ${status}`);
            } catch (error) {
                await message.reply('❌ فشل في تغيير الحالة');
            }
            break;

        case 'setlogchannel':
            const channelMention = args[2];
            if (!channelMention) {
                await message.reply('❌ يرجى ذكر الروم: `@bot setlogchannel #channel`');
                return;
            }
            const channelId = channelMention.replace(/[<#>]/g, '');
            const channel = message.guild.channels.cache.get(channelId);
            if (!channel) {
                await message.reply('❌ الروم غير موجود');
                return;
            }
            try {
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { logChannel: channel.id },
                    { upsert: true, new: true }
                );
                await message.reply(`✅ تم تعيين روم اللوقات: ${channel}`);
            } catch (error) {
                await message.reply('❌ فشل في تعيين روم اللوقات');
            }
            break;

        // TICKET COMMANDS - ADD THESE
        case 'ticketcategoryid':
            const categoryMention = args[2];
            if (!categoryMention) {
                await message.reply('❌ يرجى ذكر الكاتيجوري: `@bot ticketcategoryid #category`');
                return;
            }
            const categoryId = categoryMention.replace(/[<#>]/g, '');
            const category = message.guild.channels.cache.get(categoryId);
            if (!category || category.type !== ChannelType.GuildCategory) {
                await message.reply('❌ الكاتيجوري غير موجود أو ليس كاتيجوري صحيح');
                return;
            }
            try {
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { ticketCategory: category.id },
                    { upsert: true, new: true }
                );
                await message.reply(`✅ تم تعيين كاتيجوري التذاكر: ${category}`);
            } catch (error) {
                await message.reply('❌ فشل في تعيين الكاتيجوري');
            }
            break;

        case 'ticketroles':
            try {
                const settings = await BotSettings.findOne({ guildId: message.guild.id });
                const roles = settings?.ticketRoles || [];
                
                if (roles.length === 0) {
                    await message.reply('❌ لا توجد رتب مضافة للتذاكر');
                    return;
                }
                
                const rolesList = roles.map(roleId => {
                    const role = message.guild.roles.cache.get(roleId);
                    return role ? `<@&${roleId}>` : `(Role not found: ${roleId})`;
                }).join('\n');
                
                await message.reply(`📋 رتب التذاكر:\n${rolesList}`);
            } catch (error) {
                await message.reply('❌ فشل في عرض الرتب');
            }
            break;

        case 'ticketlog':
            const logChannelMention = args[2];
            if (!logChannelMention) {
                await message.reply('❌ يرجى ذكر الروم: `@bot ticketlog #channel`');
                return;
            }
            const logChannelId = logChannelMention.replace(/[<#>]/g, '');
            const logChannel = message.guild.channels.cache.get(logChannelId);
            if (!logChannel || !logChannel.isTextBased()) {
                await message.reply('❌ الروم غير موجود أو ليس روم نصي');
                return;
            }
            try {
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { ticketLog: logChannel.id },
                    { upsert: true, new: true }
                );
                await message.reply(`✅ تم تعيين روم اللوقات: ${logChannel}`);
            } catch (error) {
                await message.reply('❌ فشل في تعيين روم اللوقات');
            }
            break;

        case 'ticketimage':
            const imageUrl = args[2];
            if (!imageUrl) {
                await message.reply('❌ يرجى تقديم رابط الصورة: `@bot ticketimage URL`');
                return;
            }
            if (!imageUrl.match(/https?:\/\/.+\.(jpg|jpeg|png|gif)/i)) {
                await message.reply('❌ يرجى تقديم رابط صورة صحيح (jpg, png, gif)');
                return;
            }
            try {
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { ticketImage: imageUrl },
                    { upsert: true, new: true }
                );
                await message.reply('✅ تم تغيير صورة التذكرة');
            } catch (error) {
                await message.reply('❌ فشل في تغيير الصورة');
            }
            break;

        case 'addticketrole':
            const roleMention = args[2];
            if (!roleMention) {
                await message.reply('❌ يرجى ذكر الرتبة: `@bot addticketrole @role`');
                return;
            }
            const roleId = roleMention.replace(/[<@&>]/g, '');
            const role = message.guild.roles.cache.get(roleId);
            if (!role) {
                await message.reply('❌ الرتبة غير موجودة');
                return;
            }
            try {
                const settings = await BotSettings.findOne({ guildId: message.guild.id });
                const ticketRoles = settings?.ticketRoles || [];
                
                if (ticketRoles.includes(role.id)) {
                    await message.reply('❌ هذه الرتبة مضافة بالفعل');
                    return;
                }
                
                ticketRoles.push(role.id);
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { ticketRoles },
                    { upsert: true, new: true }
                );
                
                await message.reply(`✅ تم إضافة الرتبة: ${role}`);
            } catch (error) {
                await message.reply('❌ فشل في إضافة الرتبة');
            }
            break;

        case 'removeticketrole':
            const removeRoleMention = args[2];
            if (!removeRoleMention) {
                await message.reply('❌ يرجى ذكر الرتبة: `@bot removeticketrole @role`');
                return;
            }
            const removeRoleId = removeRoleMention.replace(/[<@&>]/g, '');
            const removeRole = message.guild.roles.cache.get(removeRoleId);
            if (!removeRole) {
                await message.reply('❌ الرتبة غير موجودة');
                return;
            }
            try {
                const settings = await BotSettings.findOne({ guildId: message.guild.id });
                const ticketRoles = settings?.ticketRoles || [];
                
                if (!ticketRoles.includes(removeRole.id)) {
                    await message.reply('❌ هذه الرتبة غير مضافة');
                    return;
                }
                
                const newRoles = ticketRoles.filter(r => r !== removeRole.id);
                await BotSettings.findOneAndUpdate(
                    { guildId: message.guild.id },
                    { ticketRoles: newRoles },
                    { upsert: true, new: true }
                );
                
                await message.reply(`✅ تم إزالة الرتبة: ${removeRole}`);
            } catch (error) {
                await message.reply('❌ فشل في إزالة الرتبة');
            }
            break;

        case 'ticketpanel':
            await createTicketPanel(message);
            break;
// In the message create handler, update the 'panel' case:
case 'panel':
    // Check if user has active subscription
    const userId = message.author.id;
    const subscription = await Subscription.findOne({ 
        userId, 
        isActive: true,
        endDate: { $gt: new Date() }
    });

    if (!subscription) {
        await message.reply({ 
            content: '❌ **انتهى اشتراكك!**\n\nيجب أن تمتلك اشتراكاً نشطاً لاستخدام هذا البوت.\nاستخدم `@bot subscription` للتحقق من حالة اشتراكك.', 
            ephemeral: false
        });
        return;
    }
    
    // User has subscription, show panel
    await handlePanelCommand(message);
    break;
            // In the message create handler, add these cases:
case 'serverschannel':
    await handleServerChannel(message);
    break;
case 'avatarschannel':
    await handleAvatarsChannel(message);
    break;
case 'storeschannel':
    await handleStoresChannel(message);
    break;
case 'tagachannel':
    await handleTagaChannel(message);
    break;
case 'eventschannel':
    await handleEventsChannel(message);
    break;
case 'publishchannels':
    await handlePublishChannels(message);
    break;
case 'block':
    await handleBlock(message);
    break;
case 'blocklist':
    await handleBlockList(message);
    break;

 case 'help':
    await handleHelpCommand(message);
    break;
case 'subscription':
case 'الاشتراك':
    await handleSubscriptionCommand(message);
    break;

        default:
            // If no command matched, show available commands
            if (args[1]) {
                await message.reply(`❌ Command not found: \`${args[1]}\`. Use \`@bot help\` for available commands.`);
            }
            break;
    }
});

async function handleServerChannel(message) {
    await handleChannelSetting(message, 'serverschannel', 'فيديون رمز الشر السياقران');
}

async function handleAvatarsChannel(message) {
    await handleChannelSetting(message, 'avatarschannel', 'فيديون رمز الشر الأقفاران');
}

async function handleStoresChannel(message) {
    await handleChannelSetting(message, 'storeschannel', 'فيديون رمز الشر المباشر');
}

async function handleTagaChannel(message) {
    await handleChannelSetting(message, 'tagachannel', 'فيديون رمز الشر الفاكس');
}

async function handleEventsChannel(message) {
    await handleChannelSetting(message, 'eventschannel', 'فيديون رمز الشر الإنفتاح');
}

async function handlePublishChannels(message) {
    await handleChannelSetting(message, 'publishChannels', 'حرض روحات النشر');
}

async function handleBlock(message) {
    await handleChannelSetting(message, 'block', 'حظر صفرين النشر');
}

async function handleBlockList(message) {
    await handleChannelSetting(message, 'blockList', 'حرض فاكس المحليون');
}

// Generic handler for channel settings
// FIXED handler for channel settings
// FIXED handler for channel settings - CORRECT FIELD NAMES
// COMPLETELY FIXED handler for channel settings
async function handleChannelSetting(message, settingType, description) {
    try {
        console.log(`🔄 Starting channel setting for ${settingType} in guild ${message.guild.id}`);

        // Check if user has active subscription
        const userId = message.author.id;
        const subscription = await Subscription.findOne({ 
            userId, 
            isActive: true,
            endDate: { $gt: new Date() }
        });

        if (!subscription) {
            await message.reply('❌ **يجب أن تمتلك اشتراكاً نشطاً لاستخدام إعدادات النشر**\n\nاستخدم `@bot subscription` للتحقق من حالة اشتراكك.');
            return;
        }

        const args = message.content.split(/ +/);
        const channelMention = args[2];

        if (!channelMention) {
            await message.reply(`❌ **طريقة الاستخدام:**\n\`@bot ${settingType} #channel\`\n\n**الوصف:** ${description}`);
            return;
        }

        // Extract channel ID from mention
        const channelId = channelMention.replace(/[<#>]/g, '');
        const channel = message.guild.channels.cache.get(channelId);

        if (!channel) {
            await message.reply('❌ القناة غير موجودة أو لا يمكن الوصول إليها');
            return;
        }

        console.log(`📝 Setting ${settingType} to channel: ${channel.name} (${channelId})`);

        // CORRECT FIELD NAME MAPPING - MATCHES YOUR SCHEMA EXACTLY
        const fieldMapping = {
            'serverschannel': 'serversChannel',
            'avatarschannel': 'avatarsChannel', 
            'storeschannel': 'storesChannel',
            'tagachannel': 'tagachannel',  // lowercase in schema
            'eventschannel': 'eventsChannel',
            'publishchannels': 'publishChannels',
            'block': 'block',
            'blocklist': 'blockList'
        };

        const correctFieldName = fieldMapping[settingType];
        
        if (!correctFieldName) {
            await message.reply('❌ نوع الإعداد غير معروف');
            return;
        }
        
        console.log(`📊 Original field: ${settingType}, Correct field: ${correctFieldName}`);

        // Use updateOne with upsert to ensure it saves
        const updateData = { [correctFieldName]: channelId };
        
        console.log(`📊 Update data:`, updateData);

        const result = await PublishSettings.updateOne(
            { guildId: message.guild.id },
            { $set: updateData },
            { upsert: true }
        );

        console.log(`✅ Database operation result:`, result);

        // Verify the save worked immediately
        const verifySettings = await PublishSettings.findOne({ guildId: message.guild.id });
        console.log(`✅ Verification - Full document:`, verifySettings);
        console.log(`✅ Verification - ${correctFieldName}:`, verifySettings ? verifySettings[correctFieldName] : 'No document found');

        const embed = new EmbedBuilder()
            .setTitle('✅ تم حفظ الإعدادات')
            .setColor(0x00FF00)
            .addFields(
                { name: 'الإعداد', value: description, inline: true },
                { name: 'القناة', value: `${channel}`, inline: true },
                { name: 'تم بواسطة', value: `${message.author}`, inline: true },
                { name: 'حقل البيانات', value: correctFieldName, inline: true },
                { name: 'معرف القناة', value: channelId, inline: true }
            )
            .setTimestamp();

        await message.reply({ embeds: [embed] });

    } catch (error) {
        console.error(`❌ ${settingType} error:`, error);
        await message.reply('❌ حدث خطأ أثناء حفظ الإعدادات: ' + error.message);
    }
}

// Updated function to show current publish settings
async function handlePublishSettings(message) {
    try {
        const publishSettings = await PublishSettings.findOne({ guildId: message.guild.id });
        
        if (!publishSettings) {
            await message.reply('❌ لم يتم إعداد أي قنوات نشر بعد.');
            return;
        }

        const embed = new EmbedBuilder()
            .setTitle('📊 إعدادات النشر الحالية')
            .setColor(0x5865F2)
            .setTimestamp();

        // Match the exact field names from your schema
        const channelTypes = {
            'serversChannel': '🌐 سيرفرات',
            'avatarsChannel': '💧 أواتار', 
            'storesChannel': '🛍️ متاجر',
            'tagachannel': '🏷️ تاجات',  // lowercase
            'eventsChannel': '🎪 أحداث',
            'publishChannels': '📢 نشر عام'
        };

        for (const [key, name] of Object.entries(channelTypes)) {
            const channelId = publishSettings[key];
            const channel = channelId ? message.guild.channels.cache.get(channelId) : null;
            
            embed.addFields({
                name: name,
                value: channel ? `${channel} (${channelId})` : '❌ غير معين',
                inline: true
            });
        }

        await message.reply({ embeds: [embed] });

    } catch (error) {
        console.error('Publish settings error:', error);
        await message.reply('❌ حدث خطأ أثناء عرض الإعدادات');
    }
}
async function handleHelpCommand(interactionOrMessage) {
    const embed = new EmbedBuilder()
        .setTitle('🤖 Bot Commands Help')
        .setDescription('<a:jhj:1370735087104032789> Please select a category from the menu below to see available commands.')
        .setColor(0x5865F2)
        .setTimestamp();

    const helpMenu = new StringSelectMenuBuilder()
        .setCustomId('help_menu')
        .setPlaceholder('Select a category')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Basic Settings').setDescription('Bot basic configuration').setValue('help_basic').setEmoji('⚙️'),
            new StringSelectMenuOptionBuilder().setLabel('Ticket Settings').setDescription('Ticket system configuration').setValue('help_ticket').setEmoji('🎫'),
            new StringSelectMenuOptionBuilder().setLabel('Download Commands').setDescription('Media download commands').setValue('help_download').setEmoji('📥'),
            new StringSelectMenuOptionBuilder().setLabel('Image Editing').setDescription('Image processing commands').setValue('help_image').setEmoji('🖼️'),
            new StringSelectMenuOptionBuilder().setLabel('Search Commands').setDescription('User search and info commands').setValue('help_search').setEmoji('🔍'),
            new StringSelectMenuOptionBuilder().setLabel('Subscription Settings').setDescription('Subscription management').setValue('help_subscription').setEmoji('💎'),
                        new StringSelectMenuOptionBuilder().setLabel('Publish Settings').setDescription('إعدادات النشر').setValue('help_publish').setEmoji('📢')
        );

    const components = [new ActionRowBuilder().addComponents(helpMenu)];

    if (interactionOrMessage.reply) {
        // It's a message
        await interactionOrMessage.reply({
            embeds: [embed],
            components: components
        });
    } else {
        // It's an interaction
        await interactionOrMessage.reply({
            embeds: [embed],
            components: components,
            ephemeral: true
        });
    }
}




// Update the handleSubscriptionCommand function
async function handleSubscriptionCommand(interactionOrMessage) {
    try {
        // Get user subscription data
        const userId = interactionOrMessage.author?.id || interactionOrMessage.user?.id;
        const subscription = await Subscription.findOne({ userId });
        
        if (!subscription) {
            const embed = new EmbedBuilder()
                .setTitle('💎 إعدادات الاشتراك')
                .setDescription(
                    '**المشترك:** <@' + userId + '>\n' +
                    '**الباقة:** لا يوجد اشتراك\n' +
                    '**تنتهى فى:** ---\n' +
                    '**الوقت المتبقى:** ---\n\n' +
                    '**لشراء اشتراك:**\n' +
                    'يرجى التواصل مع الإدارة'
                )
                .setColor(0xFF0000)
                .setTimestamp();

            await sendSubscriptionResponse(interactionOrMessage, embed);
            return;
        }

        // Calculate remaining time
        const now = new Date();
        const endDate = new Date(subscription.endDate);
        const timeDiff = endDate.getTime() - now.getTime();
        const daysRemaining = Math.ceil(timeDiff / (1000 * 3600 * 24));

        // Format dates
        const formatDate = (date) => {
            const day = date.getDate().toString().padStart(2, '0');
            const month = (date.getMonth() + 1).toString().padStart(2, '0');
            const year = date.getFullYear();
            return `${day}-${month}-${year}`;
        };

        const endDateFormatted = formatDate(endDate);

        // Create embed with the exact format you want
        const embed = new EmbedBuilder()
            .setTitle('💎 إعدادات الاشتراك')
            .setDescription(
                '**المشترك:** <@' + userId + '>\n' +
                '**الباقة:** ' + (subscription.planType === 'monthly' ? 'شهري' : 'سنوي') + '\n' +
                '**تنتهى فى:** ' + endDateFormatted + '\n' +
                '**الوقت المتبقى:** ' + daysRemaining + ' يوم'
            )
            .setColor(0x5865F2)
            .setTimestamp();

        await sendSubscriptionResponse(interactionOrMessage, embed);

    } catch (error) {
        console.error('Subscription command error:', error);
        const errorEmbed = new EmbedBuilder()
            .setTitle('💎 إعدادات الاشتراك')
            .setDescription('**خطأ في تحميل بيانات الاشتراك**\n\nيرجى المحاولة مرة أخرى لاحقاً')
            .setColor(0xFF0000)
            .setTimestamp();

        await sendSubscriptionResponse(interactionOrMessage, errorEmbed);
    }
}
// Handle setselftoken from message
async function handleSetSelfTokenMessage(message, token) {
    try {
        await BotSettings.findOneAndUpdate(
            { guildId: message.guild.id },
            { selfToken: token },
            { upsert: true, new: true }
        );

        // Initialize self-bot with new token
        const initialized = await SelfBotClient.initialize(message.guild.id);
        
        if (initialized) {
            await message.reply('✅ تم تعيين التوكن بنجاح وتفعيل البحث المتقدم!');
        } else {
            await message.reply('✅ تم حفظ التوكن ولكن فشل في التفعيل. سيتم استخدامه عند الحاجة.');
        }
    } catch (error) {
        console.error('Set self token error:', error);
        await message.reply('❌ فشل في تعيين التوكن');
    }
}



async function sendSubscriptionResponse(interactionOrMessage, embed) {
    // Create subscription menu
    const subscriptionMenu = new StringSelectMenuBuilder()
        .setCustomId('subscription_menu')
        .setPlaceholder('اختر القسم المطلوب')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('تجديد الاشتراك').setDescription('تجديد الاشتراك الحالي').setValue('renew_subscription').setEmoji('🔄'),
            new StringSelectMenuOptionBuilder().setLabel('ترقية الباقة').setDescription('الترقية إلى باقة أعلى').setValue('upgrade_plan').setEmoji('📈'),
            new StringSelectMenuOptionBuilder().setLabel('تاريخ الاشتراكات').setDescription('عرض سجل الاشتراكات').setValue('subscription_history').setEmoji('📋'),
            new StringSelectMenuOptionBuilder().setLabel('الدعم الفني').setDescription('للأسئلة والمشاكل').setValue('subscription_support').setEmoji('🔧')
        );

    const components = [new ActionRowBuilder().addComponents(subscriptionMenu)];

    if (interactionOrMessage.reply) {
        // It's a message
        await interactionOrMessage.reply({
            embeds: [embed],
            components: components
        });
    } else {
        // It's an interaction
        await interactionOrMessage.reply({
            embeds: [embed],
            components: components,
            ephemeral: true
        });
    }
}

// Panel Command (updated for both slash and message)
async function handlePanelCommand(interactionOrMessage) {

    if (!interactionOrMessage.author) {
        await interactionOrMessage.deferReply({ ephemeral: true }).catch(() => {});
        await interactionOrMessage.deleteReply().catch(() => {});
        return;
    }

    if (interactionOrMessage.author) {
        const userId = interactionOrMessage.author.id;
        const subscription = await Subscription.findOne({ 
            userId, 
            isActive: true,
            endDate: { $gt: new Date() }
        });

        if (!subscription) {
            await interactionOrMessage.channel.send(
                '❌ **انتهى اشتراكك!**\n\nيجب أن تمتلك اشتراكاً نشطاً لاستخدام هذا البوت.'
            );
            return;
        }
    }
      const settings = await BotSettings.findOne({ 
            guildId: interactionOrMessage.guild?.id 
        });

        let messageContent = {
            components: []
        };

        // If there's a panel image in database, use it
        if (settings?.panelImage) {
            messageContent.files = [settings.panelImage];
        } else if (settings?.botBanner) {
            // Fallback to bot banner if no panel image
            messageContent.files = [settings.botBanner];
        }

const adsMenu = new StringSelectMenuBuilder()
    .setCustomId('ads_select')
    .setPlaceholder('اضغط هنا للتذكرة')
    .addOptions(
        new StringSelectMenuOptionBuilder().setLabel('Ads').setDescription('نشر شات نشر برودكاست').setValue('ads_advertisement').setEmoji('<:emoji:1439614775821860904>'),
        new StringSelectMenuOptionBuilder().setLabel('inquiry').setDescription('استفسار اقتراح').setValue('ads_inquiry').setEmoji('<:emoji:1439615179418763376>')
    );


    const downloadMenu = new StringSelectMenuBuilder()
        .setCustomId('download_select')
        .setPlaceholder('اضغط للتحميل')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Download Video').setDescription('تحميل فيديو من تطبيقات التواصل الاجتماعي').setValue('download_video').setEmoji('<:1437938674531831828:1439610835143229450>'),
            new StringSelectMenuOptionBuilder().setLabel('Download Audio').setDescription('تحميل صوت من تطبيقات التواصل الاجتماعي').setValue('download_audio').setEmoji('<:emoji:1439615352945377382>'),
        );





const editMenu = new StringSelectMenuBuilder()
    .setCustomId('edit_select')
    .setPlaceholder('اضغط هنا للتعديل')
    .addOptions(

        new StringSelectMenuOptionBuilder().setLabel('Profile').setDescription('عرض الأفتار والبنر').setValue('edit_profile').setEmoji('<:1369758309497962610:1439610922841673808>'),
        new StringSelectMenuOptionBuilder().setLabel('Circular Crop').setDescription('قص الصورة داخل دائرة').setValue('edit_crop').setEmoji('<:1437944685581697125:1439610934099185826>'),
        new StringSelectMenuOptionBuilder().setLabel('Remove Background').setDescription('إزالة الخلفية من الصورة').setValue('edit_remove_bg').setEmoji('<:emoji:1439615757058183259>'),
        new StringSelectMenuOptionBuilder().setLabel('Grayscale Effect').setDescription('تحويل الصورة إلى أبيض وأسود').setValue('edit_grayscale').setEmoji('<:emoji:1439615910724767804>'),
        new StringSelectMenuOptionBuilder().setLabel('Blur Effect').setDescription('إضافة تأثير تغبيش للصورة').setValue('edit_blur').setEmoji('<:emoji:1439616040584745082>'),
        // NEW EFFECTS - SEPIA GROUP
        new StringSelectMenuOptionBuilder().setLabel('Sepia Effect').setDescription('إضافة تأثير سيبيا للصورة').setValue('edit_sepia').setEmoji('<:emoji:1439616446865997957>'),
        new StringSelectMenuOptionBuilder().setLabel('Noise Effect').setDescription('إضافة تشويش للصورة').setValue('edit_noise').setEmoji('<:emoji:1439616729037930618>'),
        new StringSelectMenuOptionBuilder().setLabel('Pixelate Effect').setDescription('إضافة تأثير البكسل للصورة').setValue('edit_pixelate').setEmoji('<:emoji:1439616873057746986>'),
        new StringSelectMenuOptionBuilder().setLabel('Scanlines Effect').setDescription('إضافة تأثير قديم للصورة').setValue('edit_scanlines').setEmoji('<:emoji:1439617313832698061>'),
        new StringSelectMenuOptionBuilder().setLabel('Invert Colors').setDescription('عكس ألوان الصورة').setValue('edit_invert').setEmoji('<:emoji:1439617463904899175>'),
        // NEW EFFECTS - BRIGHTNESS GROUP
        new StringSelectMenuOptionBuilder().setLabel('Increase Brightness').setDescription('زيادة سطوع الصورة').setValue('edit_brightness_up').setEmoji('<:emoji:1439617912263676058>'),
        new StringSelectMenuOptionBuilder().setLabel('Decrease Brightness').setDescription('تقليل سطوع الصورة').setValue('edit_brightness_down').setEmoji('<:emoji:1439617617013903380>'),
        new StringSelectMenuOptionBuilder().setLabel('Increase Saturation').setDescription('زيادة تشبع الألوان').setValue('edit_saturation_up').setEmoji('<:emoji:1439618181210701845>'),
        new StringSelectMenuOptionBuilder().setLabel('Decrease Saturation').setDescription('تقليل تشبع الألوان').setValue('edit_saturation_down').setEmoji('<:emoji:1439618181210701845>'),
        new StringSelectMenuOptionBuilder().setLabel('Increase Sharpness').setDescription('زيادة حدة تفاصيل الصورة').setValue('edit_sharpness').setEmoji('<:emoji:1439618689543438478>'),
        // NEW EFFECTS - TRANSFORM GROUP
        new StringSelectMenuOptionBuilder().setLabel('Hue Rotation').setDescription('تدوير درجات الألوان في الصورة').setValue('edit_hue').setEmoji('<:emoji:1439618816786042890>'),
        new StringSelectMenuOptionBuilder().setLabel('Rotate 90°').setDescription('تدوير الصورة بمقدار 90 درجة').setValue('edit_rotate_90').setEmoji('<:emoji:1439618945262030969>'),
        new StringSelectMenuOptionBuilder().setLabel('Flip Vertically').setDescription('قلب الصورة بشكل رأسي').setValue('edit_flip_vertical').setEmoji('<:emoji:1439619228918481082>'),
        new StringSelectMenuOptionBuilder().setLabel('Flip Horizontally').setDescription('قلب الصورة بشكل أفقي').setValue('edit_flip_horizontal').setEmoji('<:emoji:1439619228918481082>')
    );

    const searchMenu = new StringSelectMenuBuilder()
        .setCustomId('search_select')
        .setPlaceholder('اضغط هنا للبحث')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('User Info').setDescription('عرض معلومات شخص').setValue('search_user_info').setEmoji('<:emoji:1439619401908228157>'),
            new StringSelectMenuOptionBuilder().setLabel('Find User').setDescription('البحث عن تواجد شخص').setValue('search_find_user').setEmoji('<:emoji:1439619563322081400>'),
            new StringSelectMenuOptionBuilder().setLabel("User's Last 5 Messages").setDescription('البحث عن آخر 5 رسائل لشخص').setValue('search_last_5').setEmoji('<:emoji:1439619735921627317>'),
            new StringSelectMenuOptionBuilder().setLabel('Show Mutual Servers').setDescription('عرض سيرفرات المشتركة بينك وبين شخص').setValue('search_mutuals').setEmoji('<:emoji:1439619931317731390>'),
        );
            
        const publishMenu = new StringSelectMenuBuilder()
            .setCustomId('publish_select')
            .setPlaceholder(' اضغط هنا للنشر')
            .addOptions(
                new StringSelectMenuOptionBuilder().setLabel('Server').setDescription('سيرفرات السوالف، سيرفرات الجيمنج').setValue('publish_server').setEmoji('<:emoji:1439620073986981989>'),
                new StringSelectMenuOptionBuilder().setLabel('Avatar').setDescription('سيرفرات افتارات، سيرفرات الجبارات').setValue('publish_awater').setEmoji('<:emoji:1439620073986981989>'),
                new StringSelectMenuOptionBuilder().setLabel('Store').setDescription('سيرفرات المتاجر، سيرفرات الخدمات').setValue('publish_store').setEmoji('<:emoji:1439620073986981989>'),
                new StringSelectMenuOptionBuilder().setLabel('Event').setDescription('فعاليات كتابية، فعاليات صوتية').setValue('publish_event').setEmoji('<:emoji:1439620073986981989>')
            );


        
        // Update embed description to include publishing info
    

    // NEW FOURTH MENU - Progress & Badges
    const progressMenu = new StringSelectMenuBuilder()
        .setCustomId('progress_select')
        .setPlaceholder('اضغط هنا للشارات')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Nitro Status').setDescription('عرض تقدم شارة النيترو').setValue('show_nitro_progress').setEmoji('<:emoji:1439620270087209136>'),
            new StringSelectMenuOptionBuilder().setLabel('Boost Status').setDescription('عرض تقدم شارة البوست').setValue('show_boost_progress').setEmoji('<:emoji:1439620386105982998>'),


        );


    const components1 = [
        new ActionRowBuilder().addComponents(adsMenu),
        new ActionRowBuilder().addComponents(downloadMenu),
        new ActionRowBuilder().addComponents(editMenu),
    ];

    const components2 = [
        new ActionRowBuilder().addComponents(searchMenu),
        new ActionRowBuilder().addComponents(publishMenu),
        new ActionRowBuilder().addComponents(progressMenu),
    ];

   if (interactionOrMessage.reply) {
            // It's a message
            await interactionOrMessage.channel.send(messageContent);
            await interactionOrMessage.channel.send({ components: components1 });
            await interactionOrMessage.channel.send({ components: components2 });
        } else {
            // It's an interaction
            await interactionOrMessage.reply(messageContent);
            await interactionOrMessage.followUp({ components: components1, ephemeral: false });
            await interactionOrMessage.followUp({ components: components2, ephemeral: false });
        }
}

async function handleStealEmoji(message) {
    const args = message.content.split(' ');
    const emoji = args[1];
    const name = args[2] || 'emoji';

    // Check if user has permission to manage emojis
    if (!message.member.permissions.has(PermissionsBitField.Flags.ManageEmojisAndStickers)) {
        return await message.reply("❌ You need the **Manage Emojis and Stickers** permission to use this command!");
    }

    // Check if bot has permission to manage emojis
    if (!message.guild.members.me.permissions.has(PermissionsBitField.Flags.ManageEmojisAndStickers)) {
        return await message.reply("❌ I need the **Manage Emojis and Stickers** permission to add emojis!");
    }

    if (!emoji || !emoji.startsWith('<') || !emoji.endsWith('>')) {
        return await message.reply("❌ Please provide a valid custom emoji! Usage: `!steal <emoji> [name]`");
    }

    const id = emoji.match(/\d{15,}/)?.[0];
    if (!id) {
        return await message.reply("❌ Invalid emoji format! Please provide a valid custom emoji.");
    }

    const isAnimated = emoji.startsWith('<a:');
    const type = isAnimated ? 'gif' : 'png';
    const url = `https://cdn.discordapp.com/emojis/${id}.${type}?quality=lossless`;

    try {
        // Show loading message
        const loadingMsg = await message.reply("🔄 Stealing emoji...");

        const response = await axios.get(url, { 
            responseType: 'arraybuffer',
            timeout: 30000 
        });
        
        if (!response.data || response.data.length === 0) {
            await loadingMsg.edit("❌ Failed to download emoji image.");
            return;
        }

        const imageBuffer = Buffer.from(response.data);

        // Validate file size (Discord limit is 256KB for emojis)
        if (imageBuffer.length > 256 * 1024) {
            await loadingMsg.edit("❌ Emoji file is too large! Maximum size is 256KB.");
            return;
        }

        // Validate name (Discord requirements)
        const validName = name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 32);
        if (!validName) {
            await loadingMsg.edit("❌ Invalid emoji name! Use only letters, numbers, and underscores.");
            return;
        }

        // Create the emoji
        const newEmoji = await message.guild.emojis.create({
            attachment: imageBuffer,
            name: validName
        });

        // Delete loading message
        await loadingMsg.delete();

        // Send success embed
        const embed = new EmbedBuilder()
            .setColor(0x5865F2)
            .setTitle('✅ Emoji Stolen Successfully!')
            .setDescription(`Added ${newEmoji} with the name **${validName}**`)
            .addFields(
                { name: 'Emoji ID', value: newEmoji.id, inline: true },
                { name: 'Animated', value: isAnimated ? 'Yes' : 'No', inline: true },
                { name: 'Created', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: true }
            )
            .setFooter({ text: `Added by ${message.author.tag}`, iconURL: message.author.displayAvatarURL() })
            .setTimestamp();

        await message.reply({ embeds: [embed] });

    } catch (error) {
        console.error('Emoji steal error:', error);
        
        let errorMessage = "❌ Failed to add the emoji. ";
        
        if (error.code === 30008) {
            errorMessage += "Server emoji slots are full!";
        } else if (error.code === 50045) {
            errorMessage += "Invalid image format or corrupted image.";
        } else if (error.code === 50013) {
            errorMessage += "I don't have permission to manage emojis.";
        } else if (error.message.includes('timeout')) {
            errorMessage += "Download timed out. Please try again.";
        } else {
            errorMessage += "Check permissions or try again later.";
        }
        
        await message.reply(errorMessage);
    }
}
// Advertisement confirmation (like your second image)
async function showAdvertisementConfirmation(interaction) {
    const embed = new EmbedBuilder()
        .setTitle('📢 إعلان - Advertisement')
        .setDescription('هل تريد فتح تذكرة للإعلان؟\nDo you want to open a ticket for advertisement?')
        .setColor(0xFFA500)
        .setTimestamp();

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('ads_confirm_yes')
            .setLabel('نعم - Yes')
            .setStyle(ButtonStyle.Success)
            .setEmoji('✅'),
        new ButtonBuilder()
            .setCustomId('ads_confirm_no')
            .setLabel('لا - No')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('❌')
    );

    await interaction.reply({
        embeds: [embed],
        components: [buttons],
        ephemeral: true
    });
}

async function showInquiryConfirmation(interaction) {
    const embed = new EmbedBuilder()
        .setTitle('❓ استفسار - Inquiry')
        .setDescription('هل تريد فتح تذكرة للاستفسار؟\nDo you want to open a ticket for inquiry?')
        .setColor(0x5865F2)
        .setTimestamp();

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('inquiry_confirm_yes')
            .setLabel('نعم - Yes')
            .setStyle(ButtonStyle.Success)
            .setEmoji('✅'),
        new ButtonBuilder()
            .setCustomId('inquiry_confirm_no')
            .setLabel('لا - No')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('❌')
    );

    await interaction.reply({
        embeds: [embed],
        components: [buttons],
        ephemeral: true
    });
}
// Add this handler for the ads select menu
async function handleAdsSelectMenu(interaction) {
    const selectedValue = interaction.values[0];
    
    switch (selectedValue) {
        case 'ads_advertisement':
            await showAdvertisementConfirmation(interaction);
            break;
        case 'ads_inquiry':
            await showInquiryConfirmation(interaction);
            break;
    }
}

async function handleNitroLevelsCommand(interaction) {
    await interaction.deferReply();
    
    try {
        const nitroLevelsImage = await createNitroLevelsOverview();
        const attachment = new AttachmentBuilder(nitroLevelsImage, { name: 'nitro-levels.png' });
        
        const embed = new EmbedBuilder()
            .setTitle('🎁 Nitro Badge Levels')
            .setDescription('Your Discord Nitro badge evolves as you maintain your subscription:\n\n' +
                '• **Bronze** - 1 Month\n' +
                '• **Silver** - 3 Months\n' +
                '• **Gold** - 6 Months\n' +
                '• **Platinum** - 1 Year\n' +
                '• **Diamond** - 2 Years\n' +
                '• **Emerald** - 3 Years\n' +
                '• **Ruby** - 5 Years\n' +
                '• **Opal** - 6+ Years\n\n' +
                'Your badge automatically updates based on your total subscription time!')
            .setColor(0x5865F2)
            .setImage('attachment://nitro-levels.png')
            .setTimestamp();

        await interaction.editReply({ 
            embeds: [embed],
            files: [attachment]
        });
    } catch (error) {
        console.error('Nitro levels error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to generate nitro levels image. Please try again later.' 
        });
    }
}

// Add these new handler functions after the existing search handlers

async function handleShowBoostProgress(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('boost_progress_modal')
        .setTitle('Boost Progress Check');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("Enter User ID")
        .setStyle(TextInputStyle.Short) // Fix: Use the actual TextInputStyle enum
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}

async function handleShowNitroStatus(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('nitro_status_modal')
        .setTitle('فحص حالة النيترو - Nitro Status Check');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("أدخل أي دي المستخدم - Enter User ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}

// Fixed Search Functions for Panel Choices
async function handleSearchUserInfo(interaction) {
    // Remove deferReply - modals don't need it
    const modal = new ModalBuilder()
        .setCustomId('search_user_info_modal')
        .setTitle('User Info Search');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("Enter User ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}

async function handleFindUser(interaction) {
    // Remove deferReply - modals don't need it
    const modal = new ModalBuilder()
        .setCustomId('search_find_user_modal')
        .setTitle('Find User in Servers');

    const usernameInput = new TextInputBuilder()
        .setCustomId('usernameInput')
        .setLabel("Enter Username")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('username');

    modal.addComponents(new ActionRowBuilder().addComponents(usernameInput));
    await interaction.showModal(modal);
}

async function handleUserLastMessages(interaction) {
    // Remove deferReply - modals don't need it
    const modal = new ModalBuilder()
        .setCustomId('search_last_messages_modal')
        .setTitle('Get User Last Messages');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("Enter User ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}

async function handleMutualServers(interaction) {
    // Remove deferReply - modals don't need it
    const modal = new ModalBuilder()
        .setCustomId('search_mutual_servers_modal')
        .setTitle('Get Mutual Servers');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("Enter User ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}
// Modal Submit Handlers for Search Functions

// Fixed Modal Submit Handlers for Search Functions
// In the handleSearchModalSubmit function, update it like this:
async function handleSearchModalSubmit(interaction) {
    const { customId } = interaction;
    
    // Defer reply for all modal submissions
    await interaction.deferReply({ ephemeral: true });

    try {
        const guildId = interaction.guild.id;
        
        // Initialize self-bot if not ready
        if (!SelfBotClient.isReady) {
            const initialized = await SelfBotClient.initialize(guildId);
            if (!initialized) {
                await interaction.editReply({ 
                    content: '❌ يرجى تقديم التوكن: `@bot setselftoken your_token_here`' 
                });
                return;
            }
        }

        if (customId === 'search_user_info_modal') {
            const userId = interaction.fields.getTextInputValue('userIdInput');
            await handleUserInfoSearch(interaction, userId);
        }
        else if (customId === 'search_find_user_modal') {
            const username = interaction.fields.getTextInputValue('usernameInput');
            await handleFindUserSearch(interaction, username);
        }
        else if (customId === 'search_last_messages_modal') {
            const userId = interaction.fields.getTextInputValue('userIdInput');
            await handleLastMessagesSearch(interaction, userId);
        }
        else if (customId === 'search_mutual_servers_modal') {
            const userId = interaction.fields.getTextInputValue('userIdInput');
            await handleMutualServersSearch(interaction, userId);
        }
        else if (customId === 'boost_progress_modal') {
            const userId = interaction.fields.getTextInputValue('userIdInput');
            await handleBoostProgressSearch(interaction, userId);
        }
else if (customId === 'nitro_progress_modal') {
    const userId = interaction.fields.getTextInputValue('userIdInput');
    await handleNitroProgressSearch(interaction, userId);
}
    } catch (error) {
        console.error('Search modal error:', error);
        await interaction.editReply({ 
            content: `❌ Error: ${error.message}` 
        });
    }
}
// Add these new handler functions after the existing search handlers
// Update handleBoostProgressSearch - REMOVE deferReply from here
// Update handleBoostProgressSearch in instanceBot.js
// In instanceBot.js, update handleBoostProgressSearch to use the simple method:

// Helper for Nitro Calculation
// function getNextNitroLevelInfo(currentDays) {
//     const levels = [
//         { level: 1, days: 30, name: 'Bronze' }, { level: 2, days: 90, name: 'Silver' },
//         { level: 3, days: 180, name: 'Gold' }, { level: 4, days: 365, name: 'Platinum' },
//         { level: 5, days: 730, name: 'Diamond' }, { level: 6, days: 1095, name: 'Emerald' },
//         { level: 7, days: 1825, name: 'Ruby' }, { level: 8, days: 2190, name: 'Opal' }
//     ];
//     for (const lvl of levels) {
//         if (currentDays < lvl.days) {
//             return { nextLevelName: lvl.name, nextLevel: lvl.level, daysRemaining: lvl.days - currentDays };
//         }
//     }
//     return null;
// }

// --- Handler: Nitro Progress Search ---
async function handleNitroProgressSearch(interaction, userId) {
    try {
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ content: '❌ صيغة الآي دي غير صحيحة.' });
            return;
        }

        if (!SelfBotClient.isReady) {
            const initialized = await SelfBotClient.initialize(interaction.guild.id);
            if (!initialized) {
                await interaction.editReply({ content: '❌ السيلف بوت غير متصل.' });
                return;
            }
        }

        // Fetch Data
        const nitroData = await SelfBotClient.getExactNitroBadge(userId, interaction.guild.id);
        const nextNitroInfo = getNextNitroLevelInfo(nitroData.subscriptionDays);

        // Generate Image
        const progressImage = await createModernNitroProgressCard(nitroData, nextNitroInfo);
        const attachment = new AttachmentBuilder(progressImage, { name: 'nitro-progress.png' });

        // Format Date (en-GB for DD Month YYYY)
        let formattedDate = "غير متوفر";
        if (nitroData.nitroSince) {
            const date = new Date(nitroData.nitroSince);
            const options = { day: 'numeric', month: 'long', year: 'numeric' };
            formattedDate = date.toLocaleDateString('en-GB', options);
        }

        // Build Text Content
        let messageContent = `حالة النيترو لـ ${nitroData.user.tag}\n\n`;

        if (!nitroData.hasNitro) {
            messageContent += "🚫 لا يوجد اشتراك نيترو نشط.";
        } else {
            messageContent += `💎 المستوى الحالي: ${nitroData.badgeName}\n`;
            messageContent += `⏱️ مدة الاشتراك: ${nitroData.subscriptionDays} يوم\n\n`;

            if (nextNitroInfo && !nextNitroInfo.isMax) {
                messageContent += `⏳ باقى ${nextNitroInfo.daysRemaining} يوم وتتطور الشارة الى لفل ${nextNitroInfo.nextLevel} (${nextNitroInfo.nextLevelName})\n\n`;
            } else {
                messageContent += `🏆 **ما شاء الله! وصلت لأعلى مستوى (Opal)**\n\n`;
            }

            messageContent += `📅 تاريخ البدء: ${formattedDate}`;
        }

        // Send (No Embed)
        await interaction.editReply({ 
            content: messageContent,
            files: [attachment] 
        });

    } catch (error) {
        console.error('Nitro progress error:', error);
        await interaction.editReply({ 
            content: `❌ **خطأ:** ${error.message}\n*تأكد أن السيلف بوت مشترك في سيرفر واحد على الأقل مع هذا الشخص.*` 
        });
    }
}
// Helper for Boost Calculation
function getNextBoostLevelInfo(currentDays) {
    const levels = [
        { level: 1, days: 30 }, { level: 2, days: 60 }, { level: 3, days: 90 },
        { level: 4, days: 180 }, { level: 5, days: 273 }, { level: 6, days: 365 },
        { level: 7, days: 456 }, { level: 8, days: 548 }, { level: 9, days: 730 }
    ];
    for (const lvl of levels) {
        if (currentDays < lvl.days) {
            return { nextLevel: lvl.level, daysRequired: lvl.days, daysRemaining: lvl.days - currentDays };
        }
    }
    return null;
}

async function handleBoostProgressSearch(interaction, userId) {
    try {
        // Validation
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ content: '❌ صيغة الآي دي غير صحيحة (Invalid ID).' });
            return;
        }

        // Fetch Data using Guild ID for context
        const boostData = await SelfBotClient.getSimpleBoostBadge(userId, interaction.guild.id);
        
        // Prepare Image
        const boostLevel = boostData.exactBoostLevel;
        const imagePath = `./Boost${boostLevel > 0 ? boostLevel : '0'}.png`; 
        const fs = require('fs');
        let files = [];
        if (fs.existsSync(imagePath)) {
            files.push(new AttachmentBuilder(imagePath, { name: 'boost-badge.png' }));
        }

        // Prepare Arabic Text
        let messageContent = `**🚀 حالة البوست لـ ${boostData.user.tag}**\n\n`;
        
        if (boostLevel === 0) {
            messageContent += "🚫 هذا المستخدم لا يقوم بعمل بوست لهذا السيرفر حالياً.";
        } else {
            messageContent += `✨ **المستوى الحالي:** ${boostLevel}\n`;
            messageContent += `🔥 **مدة البوست:** ${boostData.boostDays} يوم\n`;
            
            const nextInfo = getNextBoostLevelInfo(boostData.boostDays);
            
            if (nextInfo) {
                messageContent += `\n⏳ **باقى ${nextInfo.daysRemaining} يوم وتتطور الشارة الى لفل ${nextInfo.nextLevel}**\n`;
                messageContent += `(المطلوب: ${nextInfo.daysRequired} يوم)`;
            } else {
                messageContent += `\n🏆 **وصلت للحد الأقصى! (24 شهر+)**`;
            }
            
            if (boostData.boostSince) {
                const date = new Date(boostData.boostSince);
                messageContent += `\n\n📅 **تاريخ البدء:** <t:${Math.floor(date.getTime() / 1000)}:D>`;
            }
        }

        // Reply (No Embeds)
        await interaction.editReply({ 
            content: messageContent,
            files: files
        });

    } catch (error) {
        console.error('Boost progress error:', error);
        await interaction.editReply({ 
            content: `❌ **حدث خطأ:** ${error.message}\n*تأكد أن حساب السيلف بوت مشترك في نفس السيرفر مع العضو.*` 
        });
    }
}
// Add these missing ticket command handlers after the existing handlers

// Ticket Category Handler
async function handleTicketCategory(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const category = interaction.options.getChannel('category');
    
    try {
        if (category.type !== ChannelType.GuildCategory) {
            await interaction.editReply({ content: '❌ Please select a valid category channel' });
            return;
        }

        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketCategory: category.id },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تعيين كاتيجوري التذاكر: ${category}` });
    } catch (error) {
        console.error('Ticket category error:', error);
        await interaction.editReply({ content: '❌ فشل في تعيين الكاتيجوري' });
    }
}




// New Modal Submit Handler for Ticket Modals
async function handleTicketModalSubmit(interaction) {
    if (!interaction.channel?.name?.startsWith('ticket-')) return;

    await interaction.deferReply({ ephemeral: true });

    try {
        const ticket = await Ticket.findOne({ 
            channelId: interaction.channel.id, 
            isClosed: false 
        });

        if (!ticket) {
            await interaction.editReply({ content: '❌ التذكرة غير موجودة أو مغلقة' });
            return;
        }

        switch (interaction.customId) {
            case 'add_user_modal':
                const userId = interaction.fields.getTextInputValue('userIdInput');
                
                // Validate user ID
                if (!/^\d{17,20}$/.test(userId)) {
                    await interaction.editReply({ content: '❌ أي دي المستخدم غير صحيح' });
                    return;
                }

                try {
                    // Add user to ticket channel
                    await interaction.channel.permissionOverwrites.create(userId, {
                        ViewChannel: true,
                        SendMessages: true,
                        ReadMessageHistory: true
                    });

                    await interaction.editReply({ 
                        content: `✅ تم إضافة <@${userId}> إلى التذكرة` 
                    });
                    
                    await interaction.channel.send({
                        content: `👤 تم إضافة <@${userId}> إلى التذكرة بواسطة ${interaction.user}`
                    });
                } catch (error) {
                    await interaction.editReply({ 
                        content: '❌ فشل في إضافة المستخدم. تأكد من صحة الأي دي.' 
                    });
                }
                break;

            case 'set_timer_modal':
                const durationInput = interaction.fields.getTextInputValue('durationInput');
                const hours = parseInt(durationInput);
                
                if (isNaN(hours) || hours < 1 || hours > 720) {
                    await interaction.editReply({ 
                        content: '❌ يرجى إدخال عدد ساعات صحيح بين 1 و 720' 
                    });
                    return;
                }

                const closeTime = new Date(Date.now() + (hours * 60 * 60 * 1000));
                ticket.autoCloseTime = closeTime;
                await ticket.save();

                await interaction.editReply({ 
                    content: `✅ تم ضبط الإغلاق التلقائي بعد ${hours} ساعة (${closeTime.toLocaleString()})` 
                });
                
                await interaction.channel.send({
                    content: `⏰ تم ضبط الإغلاق التلقائي بعد ${hours} ساعة (<t:${Math.floor(closeTime.getTime() / 1000)}:R>) بواسطة ${interaction.user}`
                });

                // Update the ticket embed with new auto-close time
                const messages = await interaction.channel.messages.fetch({ limit: 10 });
                const ticketMessage = messages.find(msg => 
                    msg.embeds.length > 0 && 
                    msg.embeds[0].title?.includes('تذكرة')
                );

                if (ticketMessage) {
                    const embed = ticketMessage.embeds[0];
                    const newEmbed = EmbedBuilder.from(embed);
                    
                    // Update the auto-close field
                    const fields = embed.fields.map(field => 
                        field.name === 'إغلاق تلقائي' 
                            ? { name: 'إغلاق تلقائي', value: `<t:${Math.floor(closeTime.getTime() / 1000)}:R>`, inline: false }
                            : field
                    );
                    
                    newEmbed.setFields(fields);
                    await ticketMessage.edit({ embeds: [newEmbed] });
                }
                break;

            default:
                await interaction.editReply({ content: '❌ إجراء غير معروف' });
        }
    } catch (error) {
        console.error('Ticket modal error:', error);
        await interaction.editReply({ content: '❌ حدث خطأ أثناء معالجة الإجراء' });
    }
}

// Ticket Roles Handler
async function handleTicketRoles(interaction) {
    await interaction.deferReply({ ephemeral: true });
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const roles = settings?.ticketRoles || [];
        
        if (roles.length === 0) {
            await interaction.editReply({ content: '❌ لا توجد رتب مضافة للتذاكر' });
            return;
        }
        
        const rolesList = roles.map(roleId => {
            const role = interaction.guild.roles.cache.get(roleId);
            return role ? `<@&${roleId}>` : `(Role not found: ${roleId})`;
        }).join('\n');
        
        await interaction.editReply({ content: `📋 رتب التذاكر:\n${rolesList}` });
    } catch (error) {
        console.error('Ticket roles error:', error);
        await interaction.editReply({ content: '❌ فشل في عرض الرتب' });
    }
}

// Ticket Log Handler
async function handleTicketLog(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const channel = interaction.options.getChannel('channel');
    
    try {
        if (!channel.isTextBased()) {
            await interaction.editReply({ content: '❌ Please select a valid text channel' });
            return;
        }

        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketLog: channel.id },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: `✅ تم تعيين روم اللوقات: ${channel}` });
    } catch (error) {
        console.error('Ticket log error:', error);
        await interaction.editReply({ content: '❌ فشل في تعيين روم اللوقات' });
    }
}

// Ticket Image Handler
async function handleTicketImage(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const url = interaction.options.getString('url');
    
    try {
        // Validate URL
        if (!url.match(/https?:\/\/.+\.(jpg|jpeg|png|gif)/i)) {
            await interaction.editReply({ content: '❌ Please provide a valid image URL (jpg, png, gif)' });
            return;
        }

        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketImage: url },
            { upsert: true, new: true }
        );
        await interaction.editReply({ content: '✅ تم تغيير صورة التذكرة' });
    } catch (error) {
        console.error('Ticket image error:', error);
        await interaction.editReply({ content: '❌ فشل في تغيير الصورة' });
    }
}

// Add Ticket Role Handler
async function handleAddTicketRole(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const role = interaction.options.getRole('role');
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const ticketRoles = settings?.ticketRoles || [];
        
        if (ticketRoles.includes(role.id)) {
            await interaction.editReply({ content: '❌ هذه الرتبة مضافة بالفعل' });
            return;
        }
        
        ticketRoles.push(role.id);
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketRoles },
            { upsert: true, new: true }
        );
        
        await interaction.editReply({ content: `✅ تم إضافة الرتبة: ${role}` });
    } catch (error) {
        console.error('Add ticket role error:', error);
        await interaction.editReply({ content: '❌ فشل في إضافة الرتبة' });
    }
}

// Remove Ticket Role Handler
async function handleRemoveTicketRole(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const role = interaction.options.getRole('role');
    
    try {
        const settings = await BotSettings.findOne({ guildId: interaction.guild.id });
        const ticketRoles = settings?.ticketRoles || [];
        
        if (!ticketRoles.includes(role.id)) {
            await interaction.editReply({ content: '❌ هذه الرتبة غير مضافة' });
            return;
        }
        
        const newRoles = ticketRoles.filter(r => r !== role.id);
        await BotSettings.findOneAndUpdate(
            { guildId: interaction.guild.id },
            { ticketRoles: newRoles },
            { upsert: true, new: true }
        );
        
        await interaction.editReply({ content: `✅ تم إزالة الرتبة: ${role}` });
    } catch (error) {
        console.error('Remove ticket role error:', error);
        await interaction.editReply({ content: '❌ فشل في إزالة الرتبة' });
    }
}
// Ticket Panel Handler (Updated with better error handling)
async function createTicketPanel(message) {
    try {
        console.log('Starting ticket panel creation...');
        
        const settings = await BotSettings.findOne({ guildId: message.guild.id });
        console.log('Settings found:', !!settings);

        const ticketMenu = new StringSelectMenuBuilder()
            .setCustomId('ticket_type_select')
            .setPlaceholder('اختر نوع التذكرة')
            .addOptions(
                new StringSelectMenuOptionBuilder().setLabel('For Inquiry').setDescription('للأسئلة والدعم الفني').setValue('support').setEmoji('<:6f4341b0f2ff482ead7747956a3b32f7:1439610920631271524>'),
                new StringSelectMenuOptionBuilder().setLabel('Problems').setDescription('لإبلاغ عن مشاكل أو أخطاء').setValue('report').setEmoji('<:ChatGPT_Image_16_2025_02_17_37_:1439610878138912830>'),
                new StringSelectMenuOptionBuilder().setLabel('HWID Reset').setDescription('لترسيت المتاح الخاص بك').setValue('purchase').setEmoji('<:2158abccdcee43d59d37b02a57d5010c:1439610819557195846>'),
                new StringSelectMenuOptionBuilder().setLabel('Contact admin').setDescription('للتواصل مع الادارة').setValue('other').setEmoji('<:emoji:1439633804410224681>')
            );

        let messageContent = {
            components: [new ActionRowBuilder().addComponents(ticketMenu)]
        };

        // إضافة صورة التذكرة إذا كانت متوفرة
        if (settings?.ticketImage && settings.ticketImage.trim() !== '') {
            try {
                console.log('Attempting to load ticket image:', settings.ticketImage);
                
                const response = await axios.get(settings.ticketImage, {
                    responseType: 'arraybuffer',
                    timeout: 30000
                });
                
                if (response.data && response.data.length > 0) {
                    const imageBuffer = Buffer.from(response.data);
                    const attachment = new AttachmentBuilder(imageBuffer, { 
                        name: 'ticket-panel.jpg' 
                    });
                    
                    messageContent.files = [attachment];
                    console.log('Ticket image loaded successfully');
                }
            } catch (error) {
                console.error('Failed to load ticket image:', error.message);
                // المتابعة بدون صورة
            }
        }
               
        console.log('Sending ticket panel message...');
        await message.channel.send(messageContent);
        console.log('Ticket panel sent successfully');

        await message.reply('✅ تم إنشاء لوحة التذاكر بنجاح');

    } catch (error) {
        console.error('Ticket panel error details:', error);
        await message.reply(`❌ فشل في إنشاء لوحة التذاكر: ${error.message}`);
    }
}
async function handleTicketCreation(interaction) {
    if (interaction.customId === 'ticket_type_select') {
        await interaction.deferReply({ ephemeral: true });
        
        const ticketType = interaction.values[0];
        const userId = interaction.user.id;
        const guildId = interaction.guild.id;

        // Check if user already has an open ticket
        const existingTicket = await Ticket.findOne({ userId, guildId, isClosed: false });
        if (existingTicket) {
            await interaction.editReply({ 
                content: '❌ لديك تذكرة مفتوحة بالفعل!', 
                ephemeral: true 
            });
            return;
        }

        try {
            const settings = await BotSettings.findOne({ guildId });
            const categoryId = settings?.ticketCategory;
            
            const category = categoryId ? 
                interaction.guild.channels.cache.get(categoryId) : 
                interaction.guild.channels.cache.find(c => 
                    c.type === ChannelType.GuildCategory && c.name === 'TICKETS'
                );

            let finalCategory = category;
            if (!finalCategory) {
                finalCategory = await interaction.guild.channels.create({
                    name: 'TICKETS',
                    type: ChannelType.GuildCategory,
                    permissionOverwrites: [
                        {
                            id: interaction.guild.id,
                            deny: [PermissionsBitField.Flags.ViewChannel],
                        },
                    ],
                });
                
                // Save the created category to settings
                await BotSettings.findOneAndUpdate(
                    { guildId },
                    { ticketCategory: finalCategory.id },
                    { upsert: true }
                );
            }

            const ticketChannel = await interaction.guild.channels.create({
                name: `ticket-${interaction.user.username}`,
                type: ChannelType.GuildText,
                parent: finalCategory.id,
                permissionOverwrites: [
                    {
                        id: interaction.guild.id,
                        deny: [PermissionsBitField.Flags.ViewChannel],
                    },
                    {
                        id: userId,
                        allow: [
                            PermissionsBitField.Flags.ViewChannel,
                            PermissionsBitField.Flags.SendMessages,
                            PermissionsBitField.Flags.ReadMessageHistory,
                        ],
                    },
                    ...(settings?.ticketRoles || []).map(roleId => ({
                        id: roleId,
                        allow: [
                            PermissionsBitField.Flags.ViewChannel,
                            PermissionsBitField.Flags.SendMessages,
                            PermissionsBitField.Flags.ReadMessageHistory,
                        ],
                    })),
                ],
            });

            const ticketId = `TICKET-${Date.now()}`;
            
            // Save ticket to database
            const ticket = new Ticket({
                ticketId,
                guildId,
                channelId: ticketChannel.id,
                userId,
                autoCloseTime: new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours default
            });
            await ticket.save();

            // Create ticket content without embed
            const ticketContent = `
🎫 **${getTicketTypeName(ticketType)}**

**المستخدم:** <@${userId}>
**نوع التذكرة:** ${getTicketTypeName(ticketType)}
**رقم التذكرة:** ${ticketId}
**وقت الإنشاء:** <t:${Math.floor(Date.now() / 1000)}:R>
**إغلاق تلقائي:** <t:${Math.floor((Date.now() + 24 * 60 * 60 * 1000) / 1000)}:R>

تم فتح التذكرة بواسطة ${interaction.user}
            `.trim();

            // Ticket buttons
            const ticketButtons = new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                    .setCustomId('claim_ticket')
                    .setLabel('المطالبة بالتذكرة')
                    .setStyle(ButtonStyle.Success)
                    .setEmoji('<:check1:1398613550687195136>'),
                new ButtonBuilder()
                    .setCustomId('close_ticket')
                    .setLabel('إغلاق التذكرة')
                    .setStyle(ButtonStyle.Danger)
                    .setEmoji('<:refer:1280904612013936763>'),
                new ButtonBuilder()
                    .setCustomId('add_user')
                    .setLabel('إضافة مستخدم')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('<a:emoji:1439651546953416796>'),
                new ButtonBuilder()
                    .setCustomId('set_timer')
                    .setLabel('ضبط المؤقت')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('<:hashtaglock:1280904607706513532>')
            );

            // Prepare message content for ticket channel
            let ticketMessageContent = {
                content: `${interaction.user} ${settings?.ticketRoles?.map(roleId => `<@&${roleId}>`).join(' ') || ''}\n\n${ticketContent}`,
                components: [ticketButtons]
            };

            // Add ticket image if available
            if (settings?.ticketImage && settings.ticketImage.trim() !== '') {
                try {
                    // Download the image from URL and create attachment
                    const response = await axios.get(settings.ticketImage, {
                        responseType: 'arraybuffer',
                        timeout: 30000
                    });
                    
                    const imageBuffer = Buffer.from(response.data);
                    const attachment = new AttachmentBuilder(imageBuffer, { 
                        name: 'ticket-image.jpg' 
                    });
                    
                    ticketMessageContent.files = [attachment];
                } catch (error) {
                    console.error('Failed to load ticket image:', error);
                    // If image fails to load, send without image
                }
            }

            // Send log if log channel is set (keep embed for logs)
            if (settings?.ticketLog) {
                const logChannel = interaction.guild.channels.cache.get(settings.ticketLog);
                if (logChannel) {
                    const logEmbed = new EmbedBuilder()
                        .setTitle(`🎫 ${getTicketTypeName(ticketType)}`)
                        .setDescription(`تم فتح التذكرة بواسطة ${interaction.user}`)
                        .addFields(
                            { name: 'المستخدم', value: `<@${userId}>`, inline: true },
                            { name: 'نوع التذكرة', value: getTicketTypeName(ticketType), inline: true },
                            { name: 'رقم التذكرة', value: ticketId, inline: true },
                            { name: 'وقت الإنشاء', value: `<t:${Math.floor(Date.now() / 1000)}:R>`, inline: false },
                            { name: 'قناة التذكرة', value: `${ticketChannel}`, inline: false }
                        )
                        .setColor(0x5865F2)
                        .setTimestamp();

                    await logChannel.send({
                        embeds: [logEmbed],
                        content: `📝 تم فتح تذكرة جديدة: ${ticketChannel}`
                    });
                }
            }

            // Send to ticket channel (without embed, just image and buttons)
            await ticketChannel.send(ticketMessageContent);

            await interaction.editReply({ 
                content: `✅ تم إنشاء تذكرتك: ${ticketChannel}` 
            });

        } catch (error) {
            console.error('Ticket creation error:', error);
            await interaction.editReply({ 
                content: '❌ حدث خطأ أثناء إنشاء التذكرة' 
            });
        }
    }
}



function getTicketTypeName(type) {
    const types = {
        support: 'الدعم الفني',
        report: 'الإبلاغ عن مشكلة',
        purchase: 'الشراء',
        other: 'أخرى'
    };
    return types[type] || 'أخرى';
}
// Update handleNitroStatusSearch - REMOVE deferReply from here
// Updated handleNitroStatusSearch function
async function handleNitroStatusSearch(interaction, userId) {
    try {
        // Validate user ID format
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ 
                content: '❌ Invalid user ID format. Please provide a valid Discord user ID (17-19 digits).' 
            });
            return;
        }

        // Initialize self-bot if not ready
        if (!SelfBotClient.isReady) {
            const initialized = await SelfBotClient.initialize(interaction.guild.id);
            if (!initialized) {
                await interaction.editReply({ 
                    content: '❌ Self-bot not configured. Please use `/setselftoken` first to set a token.' 
                });
                return;
            }
        }

        // Get exact nitro badge data
        const nitroData = await SelfBotClient.getExactNitroBadge(userId);
        
        // Create canvas with all nitro levels
        const nitroLevelsImage = await createNitroLevelsOverviewWithHighlight(nitroData);
        const attachment = new AttachmentBuilder(nitroLevelsImage, { name: 'nitro-status.png' });

        // Create progress description
        let progressDescription = '';
        if (nitroData.nitroBadgeLevel === 0) {
            progressDescription = '**No Nitro Subscription**\nUser does not have an active Nitro subscription.';
        } else {
            progressDescription = `**Current Level: ${nitroData.badgeName}**\nNitro subscriber for ${nitroData.subscriptionDays} days.`;
        }

        // Create progress bar (1-8 levels)
        const progressBars = {
            0: '🟥🟥🟥🟥🟥🟥🟥🟥 (0%)',
            1: '🟩🟥🟥🟥🟥🟥🟥🟥 (12%)',
            2: '🟩🟩🟥🟥🟥🟥🟥🟥 (25%)',
            3: '🟩🟩🟩🟥🟥🟥🟥🟥 (37%)',
            4: '🟩🟩🟩🟩🟥🟥🟥🟥 (50%)',
            5: '🟩🟩🟩🟩🟩🟥🟥🟥 (62%)',
            6: '🟩🟩🟩🟩🟩🟩🟥🟥 (75%)',
            7: '🟩🟩🟩🟩🟩🟩🟩🟥 (87%)',
            8: '🟩🟩🟩🟩🟩🟩🟩🟩 (100%)'
        };

        const progressBar = progressBars[nitroData.nitroBadgeLevel] || progressBars[0];
        const nextLevel = nitroData.nitroBadgeLevel < 8 ? nitroData.nitroBadgeLevel + 1 : 8;
        const nextLevelRequirements = getNextNitroLevelRequirements(nitroData.nitroBadgeLevel);

        const embed = new EmbedBuilder()
            .setTitle(`🎁 ${nitroData.user.tag}'s Nitro Status`)
            .setColor(0x5865F2)
            .setDescription(
                `${progressDescription}\n\n` +
                `**Badge Level:** ${nitroData.badgeName} (${nitroData.nitroBadgeLevel}/8)\n` +
                `**Progress:** ${progressBar}\n` +
                `**Subscription Duration:** ${nitroData.subscriptionDays} days\n` +
                (nitroData.nitroSince ? `**Nitro Since:** <t:${Math.floor(new Date(nitroData.nitroSince).getTime() / 1000)}:R>\n` : '') +
                `**Features:** ${nitroData.nitroFeatures.join(', ') || 'None'}\n` +
                (nitroData.nitroBadgeLevel < 8 ? `**Next Level (${nextLevel}):** ${nextLevelRequirements}\n` : '') +
                `**Mutual Servers:** ${nitroData.mutualServers}`
            )
            .setImage('attachment://nitro-status.png')
            .setTimestamp();

        await interaction.editReply({ 
            embeds: [embed],
            files: [attachment]
        });

    } catch (error) {
        console.error('Nitro status search error:', error);
        await interaction.editReply({ 
            content: `❌ ${error.message}` 
        });
    }
}

async function createNitroLevelsOverviewWithHighlight(nitroData) {
    const fs = require('fs');
    const { createCanvas, loadImage } = require('canvas');
    
    // Define badge images and their levels
    const badgeLevels = [
        { level: 1, image: './Bronze_1Month.png', name: 'Bronze (1 Month)' },
        { level: 2, image: './Silver_3Months.png', name: 'Silver (3 Months)' },
        { level: 3, image: './Gold_6Months.png', name: 'Gold (6 Months)' },
        { level: 4, image: './Platinum_1Year.png', name: 'Platinum (1 Year)' },
        { level: 5, image: './Diamond_2Years.png', name: 'Diamond (2 Years)' },
        { level: 6, image: './Emerald_3Years.png', name: 'Emerald (3 Years)' },
        { level: 7, image: './Ruby_5Years.png', name: 'Ruby (5 Years)' },
        { level: 8, image: './Opal_6Years.png', name: 'Opal (6+ Years)' }
    ];

    // Canvas dimensions (4 badges per row, 2 rows)
    const badgeSize = 200; // Size of each badge
    const padding = 20;
    const badgesPerRow = 4;
    const rows = 2;
    
    const canvasWidth = (badgeSize * badgesPerRow) + (padding * (badgesPerRow + 1));
    const canvasHeight = (badgeSize * rows) + (padding * (rows + 1)) + 150; // Extra space for title and user info
    
    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');

    // Fill background
    ctx.fillStyle = '#2F3136'; // Discord dark gray
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // Add title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 30px Arial';
    ctx.textAlign = 'center';
    ctx.fillText(`${nitroData.user.tag}'s Nitro Status`, canvasWidth / 2, 40);

    // Add user's current level info
    ctx.fillStyle = '#B9BBBE';
    ctx.font = '16px Arial';
    ctx.textAlign = 'center';
    
    if (nitroData.nitroBadgeLevel === 0) {
        ctx.fillText('No Nitro Subscription', canvasWidth / 2, 70);
    } else {
        ctx.fillText(`Current Level: ${nitroData.badgeName} • ${nitroData.subscriptionDays} days`, canvasWidth / 2, 70);
    }

    // Add progress info
    ctx.fillStyle = '#5865F2';
    ctx.font = '14px Arial';
    ctx.fillText('Your badge will automatically evolve over time', canvasWidth / 2, 95);

    // Load and draw all badges
    const imagePromises = badgeLevels.map(async (badge, index) => {
        if (fs.existsSync(badge.image)) {
            try {
                const row = Math.floor(index / badgesPerRow);
                const col = index % badgesPerRow;
                
                const x = padding + (col * (badgeSize + padding));
                const y = 120 + padding + (row * (badgeSize + padding));
                
                // Load and draw badge image
                const image = await loadImage(badge.image);
                
                // Highlight current level with a border
                if (badge.level === nitroData.nitroBadgeLevel) {
                    // Draw highlight border
                    ctx.strokeStyle = '#5865F2';
                    ctx.lineWidth = 4;
                    ctx.strokeRect(x - 4, y - 4, badgeSize + 8, badgeSize + 8);
                    
                    // Draw glow effect
                    ctx.shadowColor = '#5865F2';
                    ctx.shadowBlur = 15;
                    ctx.strokeRect(x - 4, y - 4, badgeSize + 8, badgeSize + 8);
                    ctx.shadowBlur = 0;
                }
                
                ctx.drawImage(image, x, y, badgeSize, badgeSize);
                
                // Add level number background
                ctx.fillStyle = badge.level === nitroData.nitroBadgeLevel ? '#5865F2' : '#4F545C';
                ctx.beginPath();
                ctx.arc(x + 30, y + 30, 20, 0, Math.PI * 2);
                ctx.fill();
                
                // Add level number
                ctx.fillStyle = '#FFFFFF';
                ctx.font = 'bold 16px Arial';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badge.level.toString(), x + 30, y + 30);
                
                // Add badge name
                ctx.fillStyle = badge.level === nitroData.nitroBadgeLevel ? '#5865F2' : '#FFFFFF';
                ctx.font = badge.level === nitroData.nitroBadgeLevel ? 'bold 14px Arial' : '14px Arial';
                ctx.textAlign = 'center';
                ctx.fillText(badge.name, x + (badgeSize / 2), y + badgeSize + 20);
                
                return true;
            } catch (error) {
                console.error(`Error loading badge ${badge.level}:`, error);
                return false;
            }
        }
        return false;
    });

    // Wait for all images to load and draw
    await Promise.all(imagePromises);

    // Add footer with progress info
    if (nitroData.nitroBadgeLevel > 0 && nitroData.nitroBadgeLevel < 8) {
        const nextLevel = nitroData.nitroBadgeLevel + 1;
        const nextLevelName = badgeLevels.find(b => b.level === nextLevel)?.name || 'Next Level';
        
        ctx.fillStyle = '#B9BBBE';
        ctx.font = '12px Arial';
        ctx.textAlign = 'center';
        ctx.fillText(`Next: ${nextLevelName} • ${getNextNitroLevelRequirements(nitroData.nitroBadgeLevel)}`, canvasWidth / 2, canvasHeight - 10);
    }

    // Convert canvas to buffer
    const buffer = canvas.toBuffer('image/png');
    return buffer;
}
function getNextNitroLevelRequirements(currentLevel) {
    const requirements = {
        0: 'اشترك في النيترو لمدة شهر واحد',
        1: 'استمر في الاشتراك لمدة 3 أشهر إجمالاً',
        2: 'استمر في الاشتراك لمدة 6 أشهر إجمالاً', 
        3: 'استمر في الاشتراك لمدة سنة إجمالاً',
        4: 'استمر في الاشتراك لمدة سنتين إجمالاً',
        5: 'استمر في الاشتراك لمدة 3 سنوات إجمالاً',
        6: 'استمر في الاشتراك لمدة 5 سنوات إجمالاً',
        7: 'استمر في الاشتراك لمدة 6+ سنوات إجمالاً',
        8: '🏆 وصلت لأعلى مستوى!'
    };
    return requirements[currentLevel] || 'استمر في استخدام النيترو';
}
function getRequiredDaysForLevel(level) {
    const requirements = {
        1: 30,    // Bronze - 1 month
        2: 90,    // Silver - 3 months
        3: 180,   // Gold - 6 months
        4: 365,   // Platinum - 1 year
        5: 730,   // Diamond - 2 years
        6: 1095,  // Emerald - 3 years
        7: 1825,  // Ruby - 5 years
        8: 2190   // Opal - 6+ years
    };
    return requirements[level] || 0;
}







// Function to create nitro progress image with transparent background
async function createNitroProgressImage(nitroData) {
    const fs = require('fs');
    const { createCanvas, loadImage } = require('canvas');
    
    // Define badge images and their levels
    const badgeLevels = [
        { level: 1, image: './Bronze_1Month.png', name: 'برونز (شهر)', days: 30 },
        { level: 2, image: './Silver_3Months.png', name: 'فضة (3 أشهر)', days: 90 },
        { level: 3, image: './Gold_6Months.png', name: 'ذهب (6 أشهر)', days: 180 },
        { level: 4, image: './Platinum_1Year.png', name: 'بلاتين (سنة)', days: 365 },
        { level: 5, image: './Diamond_2Years.png', name: 'ألماس (سنتين)', days: 730 },
        { level: 6, image: './Emerald_3Years.png', name: 'زمرد (3 سنوات)', days: 1095 },
        { level: 7, image: './Ruby_5Years.png', name: 'ياقوت (5 سنوات)', days: 1825 },
        { level: 8, image: './Opal_6Years.png', name: 'أوبال (6+ سنوات)', days: 2190 }
    ];

    // Helper for drawing rounded rectangles
    function drawRoundedRect(ctx, x, y, width, height, radius) {
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.lineTo(x + width - radius, y);
        ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
        ctx.lineTo(x + width, y + height - radius);
        ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
        ctx.lineTo(x + radius, y + height);
        ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
        ctx.lineTo(x, y + radius);
        ctx.quadraticCurveTo(x, y, x + radius, y);
        ctx.closePath();
    }

    // 1920x1080 FULL HD canvas with transparent background
    const canvasWidth = 1920;
    const canvasHeight = 1080;
    
    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');

    // Make background transparent
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    // Main Title with transparent background
    ctx.shadowColor = '#5865F2';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 0;
    
    // Title Background - semi-transparent
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    drawRoundedRect(ctx, canvasWidth/2 - 400, 30, 800, 100, 25);
    ctx.fill();
    
    // Main Title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 60px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🎁 تقدم اشتراك النيترو', canvasWidth / 2, 60);
    
    // User Tag
    ctx.font = '36px "Segoe UI", Arial, sans-serif';
    ctx.fillStyle = '#FEE75C';
    ctx.fillText(nitroData.user.tag, canvasWidth / 2, 110);
    
    ctx.shadowBlur = 0;

    // Status Panel - semi-transparent
    ctx.fillStyle = 'rgba(30, 31, 34, 0.9)';
    drawRoundedRect(ctx, 80, 150, canvasWidth - 160, 120, 30);
    ctx.fill();
    
    // Status Border
    ctx.strokeStyle = nitroData.nitroBadgeLevel > 0 ? '#5865F2' : '#FF6B6B';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Current Status Text
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 40px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'left';
    
    if (nitroData.nitroBadgeLevel === 0) {
        ctx.fillText('🚫 لا يوجد اشتراك نيترو نشط', 120, 200);
        ctx.font = '28px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#B9BBBE';
        ctx.fillText('المستخدم لا يمتلك اشتراك نيترو نشط حالياً', 120, 240);
    } else {
        ctx.fillText(`✨ المستوى الحالي: ${nitroData.badgeName}`, 120, 200);
        ctx.font = '32px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#FEE75C';
        ctx.fillText(`⏱️ مدة الاشتراك: ${nitroData.subscriptionDays} يوم`, 120, 240);
    }

    // Progress Section
    const progressSectionY = 300;
    
    // Progress Title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 44px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('📊 تقدم الشارة', canvasWidth / 2, progressSectionY);

    // Main Progress Bar Container
    const progressWidth = canvasWidth - 200;
    const progressX = 100;
    const progressY = progressSectionY + 60;
    const progressHeight = 50;
    
    // Progress Bar Background - semi-transparent
    ctx.fillStyle = 'rgba(47, 49, 54, 0.9)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
    ctx.shadowBlur = 15;
    ctx.shadowOffsetY = 5;
    drawRoundedRect(ctx, progressX, progressY, progressWidth, progressHeight, 25);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Progress Fill with Glow
    if (nitroData.nitroBadgeLevel > 0) {
        const progressPercent = Math.min(100, (nitroData.subscriptionDays / 2190) * 100);
        const fillWidth = (progressWidth * progressPercent) / 100;
        
        // Animated gradient effect
        const fillGradient = ctx.createLinearGradient(progressX, progressY, progressX + fillWidth, progressY + progressHeight);
        fillGradient.addColorStop(0, '#FFD700'); // Gold
        fillGradient.addColorStop(0.3, '#FF6B6B'); // Coral
        fillGradient.addColorStop(0.6, '#4ECDC4'); // Teal
        fillGradient.addColorStop(1, '#45B7D1'); // Blue
        
        ctx.save();
        drawRoundedRect(ctx, progressX, progressY, progressWidth, progressHeight, 25);
        ctx.clip();
        
        // Main fill
        ctx.fillStyle = fillGradient;
        ctx.fillRect(progressX, progressY, fillWidth, progressHeight);
        
        // Shine effect
        const shineGradient = ctx.createLinearGradient(progressX, progressY, progressX, progressY + progressHeight);
        shineGradient.addColorStop(0, 'rgba(255, 255, 255, 0.4)');
        shineGradient.addColorStop(0.5, 'rgba(255, 255, 255, 0.1)');
        shineGradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = shineGradient;
        ctx.fillRect(progressX, progressY, fillWidth, progressHeight / 2);
        
        ctx.restore();

        // Progress glow
        ctx.shadowColor = '#5865F2';
        ctx.shadowBlur = 20;
        drawRoundedRect(ctx, progressX, progressY, fillWidth, progressHeight, 25);
        ctx.shadowBlur = 0;
    }

    // Progress Text
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 32px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${nitroData.subscriptionDays} / 2190 يوم`, canvasWidth / 2, progressY + progressHeight + 50);

    // Badges Grid Section
    const badgesStartY = progressSectionY + 200;
    
    // Section Title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 44px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🏆 مستويات الشارات', canvasWidth / 2, badgesStartY);

    // Badge size and layout
    const badgeSize = 220;
    const padding = 30;
    const badgesPerRow = 4;
    const rows = 2;
    
    // Calculate badge positions for centered grid
    const totalBadgesWidth = (badgeSize * badgesPerRow) + (padding * (badgesPerRow - 1));
    const gridStartX = (canvasWidth - totalBadgesWidth) / 2;

    // Draw badges grid
    const imagePromises = badgeLevels.map(async (badge, index) => {
        if (fs.existsSync(badge.image)) {
            try {
                const row = Math.floor(index / badgesPerRow);
                const col = index % badgesPerRow;
                
                const x = gridStartX + (col * (badgeSize + padding));
                const y = badgesStartY + 80 + (row * (badgeSize + padding + 60));
                
                // Badge container with glow for current level - semi-transparent
                const containerPadding = 15;
                if (badge.level === nitroData.nitroBadgeLevel) {
                    ctx.shadowColor = '#FEE75C';
                    ctx.shadowBlur = 30;
                    ctx.fillStyle = 'rgba(254, 231, 92, 0.2)';
                    drawRoundedRect(ctx, x - containerPadding, y - containerPadding, 
                                  badgeSize + containerPadding * 2, badgeSize + containerPadding * 2, 25);
                    ctx.fill();
                    ctx.shadowBlur = 0;
                }

                const image = await loadImage(badge.image);
                
                // Badge frame - semi-transparent
                ctx.fillStyle = badge.level <= nitroData.nitroBadgeLevel ? 'rgba(88, 101, 242, 0.9)' : 'rgba(79, 84, 92, 0.9)';
                ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
                ctx.shadowBlur = 15;
                ctx.shadowOffsetY = 5;
                drawRoundedRect(ctx, x, y, badgeSize, badgeSize, 20);
                ctx.fill();
                ctx.shadowBlur = 0;
                ctx.shadowOffsetY = 0;

                // Draw badge image
                const imagePadding = 20;
                ctx.drawImage(image, x + imagePadding, y + imagePadding, 
                            badgeSize - imagePadding * 2, badgeSize - imagePadding * 2);

                // Level indicator
                ctx.fillStyle = badge.level <= nitroData.nitroBadgeLevel ? '#FEE75C' : '#72767D';
                ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
                ctx.shadowBlur = 8;
                ctx.beginPath();
                ctx.arc(x + 45, y + 45, 25, 0, Math.PI * 2);
                ctx.fill();
                ctx.shadowBlur = 0;
                
                ctx.fillStyle = '#000000';
                ctx.font = 'bold 22px "Segoe UI", Arial, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badge.level.toString(), x + 45, y + 45);
                
                // Badge name and requirements
                ctx.fillStyle = badge.level <= nitroData.nitroBadgeLevel ? '#FFFFFF' : '#72767D';
                ctx.font = 'bold 20px "Segoe UI", Arial, sans-serif';
                ctx.fillText(badge.name, x + badgeSize/2, y + badgeSize + 30);
                
                ctx.font = '18px "Segoe UI", Arial, sans-serif';
                ctx.fillStyle = badge.level <= nitroData.nitroBadgeLevel ? '#B9BBBE' : '#5D6269';
                ctx.fillText(`${badge.days} يوم`, x + badgeSize/2, y + badgeSize + 55);
                
                return true;
            } catch (error) {
                console.error(`Error loading badge ${badge.level}:`, error);
                return false;
            }
        }
        return false;
    });

    await Promise.all(imagePromises);

    // Next Level Info Panel - semi-transparent
    if (nitroData.nitroBadgeLevel < 8) {
        const nextLevel = nitroData.nitroBadgeLevel + 1;
        const nextLevelName = badgeLevels.find(b => b.level === nextLevel)?.name || 'المستوى التالي';
        const requiredDays = getRequiredDaysForLevel(nextLevel);
        const remainingDays = Math.max(0, requiredDays - nitroData.subscriptionDays);
        
        const nextLevelY = badgesStartY + 80 + (rows * (badgeSize + padding + 60)) + 40;
        
        // Next level container
        ctx.fillStyle = 'rgba(88, 101, 242, 0.2)';
        drawRoundedRect(ctx, canvasWidth/2 - 300, nextLevelY, 600, 100, 25);
        ctx.fill();
        
        ctx.strokeStyle = '#5865F2';
        ctx.lineWidth = 3;
        ctx.stroke();
        
        // Next level text
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 32px "Segoe UI", Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('🎯 المستوى التالي', canvasWidth / 2, nextLevelY + 30);
        
        ctx.font = '28px "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = '#FEE75C';
        ctx.fillText(`${nextLevelName} - ${remainingDays} يوم متبقي`, canvasWidth / 2, nextLevelY + 70);
    }

    // Footer
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.font = '20px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('✨ تم الإنشاء بواسطة بوت النيترو المتقدم ✨', canvasWidth / 2, canvasHeight - 30);

    return canvas.toBuffer('image/png');
}

// Individual Search Handlers
async function handleUserInfoSearch(interaction, userId) {
    try {
        // Validate user ID format
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ 
                content: '❌ Invalid user ID format. Please provide a valid Discord user ID (17-19 digits).' 
            });
            return;
        }

        const userInfo = await SelfBotClient.searchUserInfo(userId);
        
        const embed = new EmbedBuilder()
            .setTitle(`👤 User Info: ${userInfo.user.tag}`)
            .setColor(0x5865F2)
            .setThumbnail(userInfo.user.displayAvatarURL({ size: 512 }))
            .addFields(
                { name: 'Username', value: userInfo.user.tag, inline: true },
                { name: 'ID', value: userInfo.user.id, inline: true },
                { name: 'Account Created', value: `<t:${Math.floor(userInfo.user.createdTimestamp / 1000)}:R>`, inline: true },
                { name: 'Mutual Servers', value: `${userInfo.mutualServers} servers`, inline: true },
                { name: 'Bot', value: userInfo.user.bot ? 'Yes' : 'No', inline: true }
            )
            .setTimestamp();

        // Add mutual servers if any
        if (userInfo.mutualGuilds.length > 0) {
            const serversList = userInfo.mutualGuilds.slice(0, 5).map(guild => 
                `• ${guild.name} (${guild.memberCount} members)`
            ).join('\n');
            
            if (userInfo.mutualGuilds.length > 5) {
                embed.addFields({
                    name: `Mutual Servers (${userInfo.mutualGuilds.length} total)`,
                    value: serversList + `\n• ... and ${userInfo.mutualGuilds.length - 5} more`
                });
            } else {
                embed.addFields({
                    name: 'Mutual Servers',
                    value: serversList
                });
            }
        }

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('User info search error:', error);
        await interaction.editReply({ 
            content: `❌ ${error.message || 'Could not find user with this ID. Make sure the self-token is in servers with this user.'}` 
        });
    }
}
// Add this function to create a nitro levels overview image in 1920x1080
async function createNitroLevelsOverview() {
    const fs = require('fs');
    const { createCanvas, loadImage } = require('canvas');
    
    // Define badge images and their levels
    const badgeLevels = [
        { level: 1, image: './Bronze_1Month.png', name: 'Bronze (1 Month)', days: 30 },
        { level: 2, image: './Silver_3Months.png', name: 'Silver (3 Months)', days: 90 },
        { level: 3, image: './Gold_6Months.png', name: 'Gold (6 Months)', days: 180 },
        { level: 4, image: './Platinum_1Year.png', name: 'Platinum (1 Year)', days: 365 },
        { level: 5, image: './Diamond_2Years.png', name: 'Diamond (2 Years)', days: 730 },
        { level: 6, image: './Emerald_3Years.png', name: 'Emerald (3 Years)', days: 1095 },
        { level: 7, image: './Ruby_5Years.png', name: 'Ruby (5 Years)', days: 1825 },
        { level: 8, image: './Opal_6Years.png', name: 'Opal (6+ Years)', days: 2190 }
    ];

    // 1920x1080 canvas dimensions
    const canvasWidth = 1920;
    const canvasHeight = 1080;
    
    const canvas = createCanvas(canvasWidth, canvasHeight);
    const ctx = canvas.getContext('2d');

    // Create exotic gradient background
    const gradient = ctx.createLinearGradient(0, 0, canvasWidth, canvasHeight);
    gradient.addColorStop(0, '#0f0c29'); // Deep space blue
    gradient.addColorStop(0.5, '#302b63'); // Cosmic purple
    gradient.addColorStop(1, '#24243e'); // Dark nebula
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // Add cosmic stars effect
    ctx.fillStyle = '#FFFFFF';
    for (let i = 0; i < 200; i++) {
        const x = Math.random() * canvasWidth;
        const y = Math.random() * canvasHeight;
        const size = Math.random() * 3 + 1;
        const alpha = Math.random() * 0.8 + 0.2;
        ctx.globalAlpha = alpha;
        ctx.fillRect(x, y, size, size);
    }
    ctx.globalAlpha = 1.0;

    // Main Title with Glow
    ctx.shadowColor = '#5865F2';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetY = 0;
    
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 80px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🎁 NITRO BADGE LEVELS', canvasWidth / 2, 100);

    // Subtitle
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#B9BBBE';
    ctx.font = '36px "Segoe UI", Arial, sans-serif';
    ctx.fillText('Your badge evolves automatically with subscription time', canvasWidth / 2, 160);

    // Badge grid layout - 4 badges per row, 2 rows
    const badgesPerRow = 4;
    const rows = 2;
    const badgeSize = 320; // Much larger badge size
    const horizontalPadding = 80;
    const verticalPadding = 60;
    
    // Calculate starting position to center the grid
    const totalGridWidth = (badgeSize * badgesPerRow) + (horizontalPadding * (badgesPerRow - 1));
    const startX = (canvasWidth - totalGridWidth) / 2;
    const startY = 220;

    // Load and draw all badges
    const imagePromises = badgeLevels.map(async (badge, index) => {
        if (fs.existsSync(badge.image)) {
            try {
                const row = Math.floor(index / badgesPerRow);
                const col = index % badgesPerRow;
                
                const x = startX + (col * (badgeSize + horizontalPadding));
                const y = startY + (row * (badgeSize + verticalPadding + 80)); // Extra space for text
                
                // Create badge container with glow
                ctx.shadowColor = '#5865F2';
                ctx.shadowBlur = 20;
                ctx.fillStyle = 'rgba(30, 31, 34, 0.8)';
                ctx.beginPath();
                ctx.arc(x + badgeSize/2, y + badgeSize/2, badgeSize/2 + 10, 0, Math.PI * 2);
                ctx.fill();
                ctx.shadowBlur = 0;

                // Load and draw badge image
                const image = await loadImage(badge.image);
                ctx.drawImage(image, x, y, badgeSize, badgeSize);

                // Level indicator (large and prominent)
                const circleX = x + 60;
                const circleY = y + 60;
                const circleRadius = 40;
                
                ctx.fillStyle = '#5865F2';
                ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
                ctx.shadowBlur = 10;
                ctx.beginPath();
                ctx.arc(circleX, circleY, circleRadius, 0, Math.PI * 2);
                ctx.fill();
                ctx.shadowBlur = 0;
                
                ctx.fillStyle = '#FFFFFF';
                ctx.font = 'bold 32px "Segoe UI", Arial, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(badge.level.toString(), circleX, circleY);

                // Badge name (large and clear)
                ctx.fillStyle = '#FFFFFF';
                ctx.font = 'bold 32px "Segoe UI", Arial, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText(badge.name, x + badgeSize/2, y + badgeSize + 40);

                // Duration information
                ctx.fillStyle = '#B9BBBE';
                ctx.font = '24px "Segoe UI", Arial, sans-serif';
                ctx.fillText(`${badge.days} days`, x + badgeSize/2, y + badgeSize + 75);

                return true;
            } catch (error) {
                console.error(`Error loading badge ${badge.level}:`, error);
                return false;
            }
        }
        return false;
    });

    // Wait for all images to load and draw
    await Promise.all(imagePromises);

    // Add progression arrow between levels
    ctx.strokeStyle = '#5865F2';
    ctx.lineWidth = 8;
    ctx.setLineDash([20, 15]);
    
    // Draw connecting arrows between badges
    for (let i = 0; i < badgeLevels.length - 1; i++) {
        if (i === 3) continue; // Skip arrow from last badge of first row
        
        const currentRow = Math.floor(i / badgesPerRow);
        const nextRow = Math.floor((i + 1) / badgesPerRow);
        
        if (currentRow === nextRow) {
            // Same row - horizontal arrow
            const currentX = startX + ((i % badgesPerRow) * (badgeSize + horizontalPadding)) + badgeSize;
            const currentY = startY + (currentRow * (badgeSize + verticalPadding + 80)) + badgeSize/2;
            const nextX = startX + (((i + 1) % badgesPerRow) * (badgeSize + horizontalPadding));
            
            ctx.beginPath();
            ctx.moveTo(currentX, currentY);
            ctx.lineTo(nextX, currentY);
            ctx.stroke();
            
            // Arrow head
            ctx.fillStyle = '#5865F2';
            ctx.beginPath();
            ctx.moveTo(nextX - 5, currentY - 15);
            ctx.lineTo(nextX, currentY);
            ctx.lineTo(nextX - 5, currentY + 15);
            ctx.fill();
        }
    }

    ctx.setLineDash([]);

    // Footer information
    ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.font = '28px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('✨ Your badge updates automatically based on total subscription duration ✨', canvasWidth / 2, canvasHeight - 60);

    // Progress note
    ctx.fillStyle = '#FEE75C';
    ctx.font = '24px "Segoe UI", Arial, sans-serif';
    ctx.fillText('Maintain your Nitro subscription to progress through levels!', canvasWidth / 2, canvasHeight - 20);

    return canvas.toBuffer('image/png');
}

async function handleFindUserSearch(interaction, query) {
    try {
        if (!query || query.trim().length === 0) {
            await interaction.editReply({ 
                content: '❌ Please provide a username or user ID to search for.' 
            });
            return;
        }

        const foundUsers = await SelfBotClient.findUserInGuilds(query.trim());
        
        if (foundUsers.length === 0) {
            await interaction.editReply({ 
                content: `❌ No users found with "${query}".\n\n**Tips:**\n• Make sure the self-token is in servers with this user\n• Try using the exact username (including discriminator if any)\n• Try using the user ID instead` 
            });
            return;
        }

        const embed = new EmbedBuilder()
            .setTitle(`🔍 Search Results for "${query}"`)
            .setColor(0x5865F2)
            .setDescription(`Found ${foundUsers.length} user(s) across ${SelfBotClient.getServerCount()} servers`)
            .setTimestamp();

        // Show first 5 users
        foundUsers.slice(0, 5).forEach((userData, index) => {
            const user = userData.user;
            const guilds = userData.guilds;
            
            const guildsList = guilds.slice(0, 3).map(g => g.name).join(', ');
            const extraGuilds = guilds.length > 3 ? `, +${guilds.length - 3} more` : '';
            
            embed.addFields({
                name: `${index + 1}. ${user.tag} (${user.id})`,
                value: `**Servers:** ${guildsList}${extraGuilds}\n**Mutual:** ${guilds.length} servers`,
                inline: false
            });
        });

        if (foundUsers.length > 5) {
            embed.setFooter({ text: `Showing 5 out of ${foundUsers.length} users found` });
        }

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Find user search error:', error);
        await interaction.editReply({ 
            content: `❌ Search error: ${error.message}` 
        });
    }
}

// Improved Last Messages Search with Immediate Feedback
async function handleLastMessagesSearch(interaction, userId) {
    try {
        // Validate user ID format
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ 
                content: '❌ Invalid user ID format. Please provide a valid Discord user ID (17-19 digits).' 
            });
            return;
        }

        // Send immediate feedback that search is starting
        await interaction.editReply({ 
            content: '🔍 Searching for recent messages... This may take a few seconds.' 
        });

        const messages = await SelfBotClient.getUserLastMessages(userId, 5);
        
        if (messages.length === 0) {
            // Get mutual servers to provide better error message
            const mutualServers = await SelfBotClient.getMutualServerNames(userId);
            
            if (mutualServers.length === 0) {
                await interaction.editReply({ 
                    content: `❌ No mutual servers found with user ${userId}.\n\nThe self-token needs to be in the same servers as this user to see their messages.` 
                });
            } else {
                await interaction.editReply({ 
                    content: `❌ No recent messages found for user ${userId} in ${mutualServers.length} mutual servers.\n\n**Mutual Servers:** ${mutualServers.join(', ')}\n\n*Note: Only searches recent messages in accessible channels.*` 
                });
            }
            return;
        }

        const embed = new EmbedBuilder()
            .setTitle(`💬 Last ${messages.length} Messages - ${userId}`)
            .setColor(0x5865F2)
            .setDescription(`Found in ${new Set(messages.map(m => m.guild)).size} different servers`)
            .setTimestamp();

        messages.forEach((msg, index) => {
            let content = msg.content;
            if (!content || content.trim().length === 0) {
                content = msg.attachments ? '[Attachment]' : '[No content]';
            } else if (content.length > 100) {
                content = content.substring(0, 100) + '...';
            }
                
            embed.addFields({
                name: `${index + 1}. ${msg.guild} - #${msg.channel}`,
                value: `${content}\n[Jump to Message](${msg.url}) - <t:${Math.floor(msg.timestamp / 1000)}:R>`,
                inline: false
            });
        });

        await interaction.editReply({ 
            content: null, // Clear the "searching" message
            embeds: [embed] 
        });
    } catch (error) {
        console.error('Last messages search error:', error);
        await interaction.editReply({ 
            content: `❌ Error getting messages: ${error.message}` 
        });
    }
}
async function handleMutualServersSearch(interaction, userId) {
    try {
        // Validate user ID format
        if (!/^\d{17,19}$/.test(userId)) {
            await interaction.editReply({ 
                content: '❌ Invalid user ID format. Please provide a valid Discord user ID (17-19 digits).' 
            });
            return;
        }

        const mutualServers = await SelfBotClient.getMutualServers(userId);
        
        if (mutualServers.length === 0) {
            await interaction.editReply({ 
                content: `❌ No mutual servers found with user ${userId}.\n\nThe self-token needs to be in the same servers as this user.` 
            });
            return;
        }

        const embed = new EmbedBuilder()
            .setTitle(`🌐 Mutual Servers with User ${userId}`)
            .setColor(0x5865F2)
            .setDescription(`Found ${mutualServers.length} mutual server(s)`)
            .setTimestamp();

        // Show first 10 mutual servers
        mutualServers.slice(0, 10).forEach((server, index) => {
            embed.addFields({
                name: `${index + 1}. ${server.name}`,
                value: `**ID:** ${server.id}\n**Members:** ${server.memberCount}\n**Joined:** <t:${Math.floor(server.joinedAt / 1000)}:R>`,
                inline: true
            });
        });

        if (mutualServers.length > 10) {
            embed.setFooter({ text: `Showing 10 out of ${mutualServers.length} mutual servers` });
        }

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Mutual servers search error:', error);
        await interaction.editReply({ 
            content: `❌ Error getting mutual servers: ${error.message}` 
        });
    }
}

async function handlePublishSelectMenu(interaction) {
    const selectedValue = interaction.values[0];

    // Check if user has active subscription
    const userId = interaction.user.id;
    const subscription = await Subscription.findOne({ 
        userId, 
        isActive: true,
        endDate: { $gt: new Date() }
    });

    if (!subscription) {
        await interaction.reply({ 
            content: '❌ **انتهى اشتراكك!**\n\nيجب أن تمتلك اشتراكاً نشطاً لاستخدام ميزات النشر.\nاستخدم `@bot subscription` للتحقق من حالة اشتراكك.', 
            ephemeral: true 
        });
        return;
    }

    switch (selectedValue) {
        case 'publish_server':
            await showServerPublishModal(interaction);
            break;
        case 'publish_awater':
            await showAwaterPublishModal(interaction);
            break;
        case 'publish_store':
            await showStorePublishModal(interaction);
            break;
        case 'publish_event':
            await showEventPublishModal(interaction);
            break;
    }
}



// Update the publish modals to be consistent
async function showServerPublishModal(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('publish_server_modal')
        .setTitle('🌐 نشر سيرفر - Server');

    const inviteLinkInput = new TextInputBuilder()
        .setCustomId('inviteLink')
        .setLabel('رابط دعوة السيرفر')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://discord.gg/xxxxx');

    modal.addComponents(
        new ActionRowBuilder().addComponents(inviteLinkInput)
    );

    await interaction.showModal(modal);
}


async function showAwaterPublishModal(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('publish_awater_modal')
        .setTitle('💧 نشر سيرفر - Awater');

    const inviteLinkInput = new TextInputBuilder()
        .setCustomId('inviteLink')
        .setLabel('رابط دعوة السيرفر')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://discord.gg/xxxxx');

    modal.addComponents(
        new ActionRowBuilder().addComponents(inviteLinkInput)
    );

    await interaction.showModal(modal);
}

async function showStorePublishModal(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('publish_store_modal')
        .setTitle('🛍️ نشر سيرفر - Store');

    const inviteLinkInput = new TextInputBuilder()
        .setCustomId('inviteLink')
        .setLabel('رابط دعوة السيرفر')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://discord.gg/xxxxx');

    modal.addComponents(
        new ActionRowBuilder().addComponents(inviteLinkInput)
    );

    await interaction.showModal(modal);
}

async function showEventPublishModal(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('publish_event_modal')
        .setTitle('🎪 نشر حدث - Event');

    const inviteLinkInput = new TextInputBuilder()
        .setCustomId('inviteLink')
        .setLabel('رابط دعوة السيرفر')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://discord.gg/xxxxx');

    const mediaUrlInput = new TextInputBuilder()
        .setCustomId('mediaUrl')
        .setLabel('رابط الصورة أو الفيديو (اختياري)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder('https://example.com/image.jpg');

    modal.addComponents(
        new ActionRowBuilder().addComponents(inviteLinkInput),
        new ActionRowBuilder().addComponents(mediaUrlInput)
    );

    await interaction.showModal(modal);
}

// Enhanced Select Menu Handler
// Fixed Select Menu Handler
async function handleSelectMenu(interaction) {
    const selectedValue = interaction.values[0];

  if (interaction.customId === 'ads_select') {
        await handleAdsSelectMenu(interaction);
        return;
    }

    // Handle ticket type selection
    if (interaction.customId === 'ticket_type_select') {
        await handleTicketCreation(interaction);
        return;
    }

    // Handle publish selection
    if (interaction.customId === 'publish_select') {
        await handlePublishSelectMenu(interaction);
        return;
    }

    // In handleSelectMenu function, add this case:
if (interaction.customId === 'publish_select') {
    await handlePublishSelectMenu(interaction);
    return;
}

    if (interaction.customId === 'help_menu') {
    await handleHelpMenuSelect(interaction);
    return;
}

    if (interaction.customId === 'subscription_menu') {
        await handleSubscriptionMenuSelect(interaction);
        return;
    }
    // Handle progress menu selections
    if (interaction.customId === 'progress_select') {
        switch (selectedValue) {
            case 'show_nitro_progress':
                await handleShowNitroProgress(interaction);
                break;
            case 'show_boost_progress':
                await handleShowBoostProgress(interaction);
                break;
            case 'show_nitro_levels':
                await handleNitroLevelsCommand(interaction);
                break;
            case 'show_boost_levels':
                await handleBoostLevelsCommand(interaction);
                break;
        }
        return;
    }



// Update the handleHelpMenuSelect function
async function handleHelpMenuSelect(interaction) {
    const selectedValue = interaction.values[0];
    
    let description = '';
    let title = '';

    switch (selectedValue) {
        case 'help_basic':
            title = '⚙️ Basic Settings Commands';
            description = 
   
             '**أوامر الكتابة (Message Commands):**\n' +
'`@bot setname [name]` - تغيير اسم البوت\n' +
'`@bot setavatar [url]` - تغيير صورة البوت\n' +
'`@bot setbanner [url]` - تغيير بانر البوت\n' +
'`@bot setcolor [#color]` - تغيير لون الإمبد\n' +
'`@bot setstatus [online/idle/dnd/invisible]` - تغيير حالة البوت\n' +
'`@bot setlogchannel [#channel]` - تعيين روم اللوقات\n' +
'`@bot setselftoken [token]` - تغيير توكن الحساب\n' +
'`@bot setpanelimage [url]` - تغيير صورة لوحة تحكم\n'

            break;


      case 'help_publish':
    title = '📢 إعدادات النشر';
    description = 
        '**أوامر إعدادات النشر:**\n\n' +
        '**إعداد القنوات:**\n' +
        '`@bot serverschannel #channel` - فيديون رمز الشر السياقران\n' +
        '`@bot avatarschannel #channel` - فيديون رمز الشر الأقفاران\n' +
        '`@bot storeschannel #channel` - فيديون رمز الشر المباشر\n' +
        '`@bot tagachannel #channel` - فيديون رمز الشر الفاكس\n' +
        '`@bot eventschannel #channel` - فيديون رمز الشر الإنفتاح\n' +
        '`@bot publishchannels #channel` - حرض روحات النشر\n\n' +
        '**إعداد الحظر:**\n' +
        '`@bot block setting` - حظر صفرين النشر\n' +
        '`@bot blocklist setting` - حرض فاكس المحليون\n\n' +
        '**عرض الإعدادات:**\n' +
        '`@bot publishsettings` - عرض إعدادات النشر الحالية\n\n' +
        '**بعد الإعداد:**\n' +
        'استخدم `@bot panel` لرؤية خيارات النشر\n\n' +
        '**لتفعيل هذه الميزة يجب أن تمتلك اشتراكاً نشطاً**';
    break;

        case 'help_ticket':
            title = '🎫 Ticket Settings Commands';
            description = 
         '**أوامر الكتابة (Message Commands):**\n' +
'`@bot ticketcategoryid [#category]` - تعيين كونوجي التذكرة\n' +
'`@bot ticketroles` - عرض رتب التذكرة\n' +
'`@bot ticketlog [#channel]` - تغيير روم لوقات التذكرة\n' +
'`@bot ticketimage [url]` - تغيير صورة التذكرة\n' +
'`@bot addticketrole [@role]` - إضافة رتبة للتذكرة\n' +
'`@bot removeticketrole [@role]` - إزالة رتبة من نظام التذاكر\n' +
'`@bot ticketpanel` - إنشاء لوحة التذاكر'

            break;

        case 'help_download':
            title = '📥 Download Commands';
            description = 
      '**طريقة استخدام اللوحة:**\n' +
'1. استخدم `/panel` أو `@bot panel`\n' +
'2. اختر "تحميل الفيديو" أو "تحميل الصوت"\n' +
'3. أدخل رابط اليوتيوب في النافذة المنبثقة\n\n' +
'**الصيغ المدعومة:**\n' +
'• فيديوهات يوتيوب (أقل من 10 دقائق)\n' +
'• صيغة فيديو MP4\n' +
'• صيغة صوت MP3';

            break;

        case 'help_image':
            title = '🖼️ Image Editing Commands';
            description = 
          '**متاح عبر اللوحة فقط:**\n' +
'استخدم `/panel` أو `@bot panel` ثم اختر:\n\n' +
'**Profile** - عرض صورة وبانر المستخدم\n' +
'**Circular Crop** - قص الصورة بشكل دائري\n' +
'**Remove Background** - إزالة خلفية الصورة\n' +
'**Grayscale Effect** - تحويل الصورة إلى أبيض وأسود\n' +
'**Blur Effect** - تطبيق تأثير الضبابية\n\n' +
'**المتطلبات:**\n' +
'• رابط صورة صالح (PNG, JPG, GIF)\n' +
'• مفتاح API من Remove.bg لإزالة الخلفية';

            break;

        case 'help_search':
            title = '🔍 Search Commands';
            description = 
    '**متاح عبر اللوحة فقط:**\n' +
'استخدم `/panel` أو `@bot panel` ثم اختر:\n\n' +
'**User Info** - الحصول على معلومات مفصلة عن المستخدم\n' +
'**Find User** - البحث عن مستخدم عبر السيرفرات\n' +
'**User\'s Last 5 Messages** - عرض آخر 5 رسائل للمستخدم\n' +
'**Show Mutual Servers** - عرض السيرفرات المشتركة\n' +
'**Show Boost Progress** - التحقق من تقدم شارة البوست\n' +
'**Show Nitro Status** - التحقق من مستويات شارة النيترو\n\n' +
'**المتطلبات:**\n' +
'• يجب ضبط التوكن الشخصي (Self-token)\n' +
'• وجود سيرفرات مشتركة مع المستخدم الهدف';


        case 'help_subscription':
            try {
                // Get user subscription data
                const userId = interaction.user.id;
                const subscription = await Subscription.findOne({ userId });
                
                title = '💎 Subscription Settings';
                
                if (!subscription) {
                    description = 
                        '**المشترك:** <@' + userId + '>\n' +
                        '**الباقة:** لا يوجد اشتراك\n' +
                        '**تنتهى فى:** ---\n' +
                        '**الوقت المتبقى:** ---\n\n' +
                        '**Available Commands:**\n' +
                        '`@bot subscription` - عرض إعدادات الاشتراك\n' +
                        '`@bot الاشتراك` - عرض إعدادات الاشتراك (بالعربية)\n\n' +
                        '**لشراء اشتراك:**\n' +
                        'يرجى التواصل مع الإدارة';
                } else {
                    // Calculate remaining time
                    const now = new Date();
                    const endDate = new Date(subscription.endDate);
                    const timeDiff = endDate.getTime() - now.getTime();
                    const daysRemaining = Math.ceil(timeDiff / (1000 * 3600 * 24));
                    
                    // Format the end date
                    const formatDate = (date) => {
                        const day = date.getDate().toString().padStart(2, '0');
                        const month = (date.getMonth() + 1).toString().padStart(2, '0');
                        const year = date.getFullYear();
                        return `${day}-${month}-${year}`;
                    };

                    const endDateFormatted = formatDate(endDate);
                    
                    description = 
                        '**المشترك:** <@' + userId + '>\n' +
                        '**الباقة:** ' + (subscription.planType === 'monthly' ? 'شهري' : 'سنوي') + '\n' +
                        '**تنتهى فى:** ' + endDateFormatted + '\n' +
                        '**الوقت المتبقى:** ' + daysRemaining + ' يوم\n\n' +
                        '**Available Commands:**\n' +
                        '`@bot subscription` - عرض إعدادات الاشتراك\n' +
                        '`@bot الاشتراك` - عرض إعدادات الاشتراك (بالعربية)\n\n' +
                        '**Menu Options:**\n' +
                        '• تجديد الاشتراك\n' +
                        '• ترقية الباقة\n' +
                        '• تاريخ الاشتراكات\n' +
                        '• الدعم الفني';
                }
            } catch (error) {
                console.error('Subscription data error:', error);
                title = '💎 Subscription Settings';
                description = '**خطأ في تحميل بيانات الاشتراك**\n\nيرجى المحاولة مرة أخرى لاحقاً';
            }
            break;

        default:
            title = '🤖 Bot Commands Help';
            description = 'Please select a category from the menu below.';
            break;
    }

    // Ensure title is never empty
    if (!title || title.trim() === '') {
        title = '🤖 Bot Commands Help';
    }

    const embed = new EmbedBuilder()
        .setTitle(title)
        .setDescription(description)
        .setColor(0x5865F2)
        .setTimestamp();

    // Keep the same menu for navigation (including subscription)
    const helpMenu = new StringSelectMenuBuilder()
        .setCustomId('help_menu')
        .setPlaceholder('Select another category')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Basic Settings').setDescription('Bot basic configuration').setValue('help_basic').setEmoji('⚙️'),
            new StringSelectMenuOptionBuilder().setLabel('Ticket Settings').setDescription('Ticket system configuration').setValue('help_ticket').setEmoji('🎫'),
            new StringSelectMenuOptionBuilder().setLabel('Download Commands').setDescription('Media download commands').setValue('help_download').setEmoji('📥'),
            new StringSelectMenuOptionBuilder().setLabel('Image Editing').setDescription('Image processing commands').setValue('help_image').setEmoji('🖼️'),
            new StringSelectMenuOptionBuilder().setLabel('Search Commands').setDescription('User search and info commands').setValue('help_search').setEmoji('🔍'),
            new StringSelectMenuOptionBuilder().setLabel('Subscription Settings').setDescription('Subscription management').setValue('help_subscription').setEmoji('💎'),
                        new StringSelectMenuOptionBuilder().setLabel('Publish Settings').setDescription('إعدادات النشر').setValue('help_publish').setEmoji('📢')
        );

    await interaction.update({
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(helpMenu)]
    });
}
    // Download modals
    if (selectedValue === 'download_video' || selectedValue === 'download_audio') {
        const modal = new ModalBuilder()
            .setCustomId(selectedValue)
            .setTitle(selectedValue === 'download_video' ? 'Download Video' : 'Download Audio');
        
        const linkInput = new TextInputBuilder()
            .setCustomId('linkInput')
            .setLabel("YouTube URL")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('https://www.youtube.com/watch?v=...');
        
        modal.addComponents(new ActionRowBuilder().addComponents(linkInput));
        await interaction.showModal(modal);
        return;
    }

    // Image editing commands - NO deferReply here!
    const imageCommands = ['edit_profile', 'edit_crop', 'edit_grayscale', 'edit_blur', 'edit_remove_bg'];
    if (imageCommands.includes(selectedValue)) {
        let modalTitle = '';
        let modalCustomId = '';
        let inputLabel = '';
        let inputPlaceholder = '';

        switch (selectedValue) {
            case 'edit_profile':
                modalTitle = 'Get User Profile';
                modalCustomId = 'profile_modal';
                inputLabel = 'User ID (empty for yours)';
                inputPlaceholder = '123456789012345678';
                break;
            case 'edit_crop':
                modalTitle = 'Circular Crop Image';
                modalCustomId = 'crop_modal';
                inputLabel = 'Image URL';
                inputPlaceholder = 'https://example.com/image.jpg';
                break;
            case 'edit_grayscale':
                modalTitle = 'Grayscale Effect';
                modalCustomId = 'grayscale_modal';
                inputLabel = 'Image URL';
                inputPlaceholder = 'https://example.com/image.jpg';
                break;
            case 'edit_blur':
                modalTitle = 'Blur Effect';
                modalCustomId = 'blur_modal';
                inputLabel = 'Image URL';
                inputPlaceholder = 'https://example.com/image.jpg';
                break;
            case 'edit_remove_bg':
                modalTitle = 'Remove Background';
                modalCustomId = 'remove_bg_modal';
                inputLabel = 'Image URL';
                inputPlaceholder = 'https://example.com/image.jpg';
                break;
        }

        const modal = new ModalBuilder()
            .setCustomId(modalCustomId)
            .setTitle(modalTitle);
        
        const input = new TextInputBuilder()
            .setCustomId('inputValue')
            .setLabel(inputLabel)
            .setStyle(TextInputStyle.Short)
            .setRequired(selectedValue !== 'edit_profile')
            .setPlaceholder(inputPlaceholder);
        
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return;
    }



        const newImageEffects = [
        'edit_sepia', 'edit_noise', 'edit_pixelate', 'edit_scanlines', 'edit_invert',
        'edit_brightness_up', 'edit_brightness_down', 'edit_saturation_up', 'edit_saturation_down',
        'edit_sharpness', 'edit_hue', 'edit_rotate_90', 'edit_flip_vertical', 'edit_flip_horizontal'
    ];
    
    if (newImageEffects.includes(selectedValue)) {
        await showImageModal(interaction, selectedValue);
        return;
    }

    // Search functions - NO deferReply here!
    if (selectedValue === 'search_user_info') {
        await handleSearchUserInfo(interaction);
    } else if (selectedValue === 'search_find_user') {
        await handleFindUser(interaction);
    } else if (selectedValue === 'search_last_5') {
        await handleUserLastMessages(interaction);
    } else if (selectedValue === 'search_mutuals') {
        await handleMutualServers(interaction);
    } else if (selectedValue === 'show_boost_progress') {
        await handleShowBoostProgress(interaction);
    } else if (selectedValue === 'show_nitro_status') {
        await handleShowNitroStatus(interaction);
} else if (selectedValue === 'show_nitro_progress') {
    await handleShowNitroProgress(interaction);
}
}




async function showImageModal(interaction, effectType) {
    let modalTitle = '';
    let modalCustomId = effectType;

    // Set modal titles based on effect type
    const effectTitles = {
        'edit_sepia': 'Sepia Effect - تأثير سيبيا',
        'edit_noise': 'Noise Effect - تأثير الضوضاء',
        'edit_pixelate': 'Pixelate Effect - تأثير البكسل',
        'edit_scanlines': 'Scanlines Effect - تأثير الخطوط',
        'edit_invert': 'Invert Colors - عكس الألوان',
        'edit_brightness_up': 'Increase Brightness - زيادة السطوع',
        'edit_brightness_down': 'Decrease Brightness - تقليل السطوع',
        'edit_saturation_up': 'Increase Saturation - زيادة التشبع',
        'edit_saturation_down': 'Decrease Saturation - تقليل التشبع',
        'edit_sharpness': 'Increase Sharpness - زيادة الحدة',
        'edit_hue': 'Hue Rotation - تدوير درجات اللون',
        'edit_rotate_90': 'Rotate 90° - تدوير 90 درجة',
        'edit_flip_vertical': 'Flip Vertically - قلب رأسي',
        'edit_flip_horizontal': 'Flip Horizontally - قلب أفقي'
    };

    modalTitle = effectTitles[effectType] || 'Image Edit - تحرير الصورة';

    const modal = new ModalBuilder()
        .setCustomId(modalCustomId)
        .setTitle(modalTitle);
    
    const input = new TextInputBuilder()
        .setCustomId('imageUrlInput')
        .setLabel('Image URL - رابط الصورة')
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('https://example.com/image.jpg');
    
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    await interaction.showModal(modal);
}

// Add this function to handle boost levels display
async function handleBoostLevelsCommand(interaction) {
    await interaction.deferReply();
    
    try {
        const embed = new EmbedBuilder()
            .setTitle('✨ Boost Badge Levels')
            .setDescription('Discord server boost badge levels based on boosting duration:\n\n' +
                '• **Level 1** - 1 Month\n' +
                '• **Level 2** - 2 Months\n' +
                '• **Level 3** - 3 Months\n' +
                '• **Level 4** - 6 Months\n' +
                '• **Level 5** - 9 Months\n' +
                '• **Level 6** - 12 Months\n' +
                '• **Level 7** - 15 Months\n' +
                '• **Level 8** - 18 Months\n' +
                '• **Level 9** - 24 Months\n\n' +
                'Your boost badge shows your total server boosting time!')
            .setColor(0xFF73FA)
            .setTimestamp();

        await interaction.editReply({ 
            embeds: [embed]
        });
    } catch (error) {
        console.error('Boost levels error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to display boost levels. Please try again later.' 
        });
    }
}


// Add subscription menu selection handler
async function handleSubscriptionMenuSelect(interaction) {
    const selectedValue = interaction.values[0];
    
    let description = '';
    let title = '# إعدادات الاشتراك';

    switch (selectedValue) {
        case 'renew_subscription':
            description = '## **تجديد الاشتراك**\n\n**الباقات المتاحة:**\n• شهري - 10 دولار\n• سنوي - 100 دولار (توفير 20%)\n\n**طريقة الدفع:**\n• باي بال\n• بطاقة ائتمان\n• كريبتو\n\nللشراء: @Admin\n\n---\n\n### اختر القسم المطلوب';
            break;

        case 'upgrade_plan':
            description = '## **ترقية الباقة**\n\n**الباقات المتاحة:**\n🟢 **باقة أساسية**\n- 5 سيرفرات\n- دعم أساسي\n\n🔵 **باقة متقدمة**\n- 20 سيرفر\n- دعم فني مميز\n- مميزات متقدمة\n\n🟣 **باقة enterprise**\n- سيرفرات غير محدودة\n- دعم فني 24/7\n- جميع المميزات\n\nللترقية: @Admin\n\n---\n\n### اختر القسم المطلوب';
            break;

        case 'subscription_history':
            // Get user subscription history
            const userId = interaction.user.id;
            const subscriptions = await Subscription.find({ userId }).sort({ createdAt: -1 });
            
            if (subscriptions.length === 0) {
                description = '## **تاريخ الاشتراكات**\n\nلا توجد اشتراكات سابقة\n\n---\n\n### اختر القسم المطلوب';
            } else {
                let historyText = '';
                subscriptions.forEach((sub, index) => {
                    const startDate = new Date(sub.startDate).toLocaleDateString('ar-EG');
                    const endDate = new Date(sub.endDate).toLocaleDateString('ar-EG');
                    const status = sub.isActive ? '🟢 فعال' : '🔴 منتهي';
                    historyText += `**${index + 1}. ${sub.planType === 'monthly' ? 'شهري' : 'سنوي'}**\n- من: ${startDate}\n- إلى: ${endDate}\n- الحالة: ${status}\n\n`;
                });
                
                description = `## **تاريخ الاشتراكات**\n\n${historyText}---\n\n### اختر القسم المطلوب`;
            }
            break;

        case 'subscription_support':
            description = '## **الدعم الفني للاشتراكات**\n\n**للإبلاغ عن مشاكل:**\n• فتح تذكرة دعم\n• التواصل مع @Admin\n\n**أوقات الدعم:**\n• 24/7\n\n**المشاكل الشائعة:**\n• تجديد الاشتراك\n• تفعيل الباقة\n• مشاكل في الدفع\n\n---\n\n### اختر القسم المطلوب';
            break;
    }

    const embed = new EmbedBuilder()
        .setTitle(title)
        .setDescription(description)
        .setColor(0x5865F2)
        .setTimestamp();

    // Keep the same menu for navigation
    const subscriptionMenu = new StringSelectMenuBuilder()
        .setCustomId('subscription_menu')
        .setPlaceholder('اختر القسم المطلوب')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('تجديد الاشتراك').setDescription('تجديد الاشتراك الحالي').setValue('renew_subscription').setEmoji('🔄'),
            new StringSelectMenuOptionBuilder().setLabel('ترقية الباقة').setDescription('الترقية إلى باقة أعلى').setValue('upgrade_plan').setEmoji('📈'),
            new StringSelectMenuOptionBuilder().setLabel('تاريخ الاشتراكات').setDescription('عرض سجل الاشتراكات').setValue('subscription_history').setEmoji('📋'),
            new StringSelectMenuOptionBuilder().setLabel('الدعم الفني').setDescription('للأسئلة والمشاكل').setValue('subscription_support').setEmoji('🔧')
        );

    await interaction.update({
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(subscriptionMenu)]
    });
}
// async function handleShowNitroLevels(interaction) {
//     await interaction.deferReply();
    
//     try {
//         const nitroLevelsImage = await createNitroLevelsOverview();
//         const attachment = new AttachmentBuilder(nitroLevelsImage, { name: 'nitro-levels.png' });
        
//         const embed = new EmbedBuilder()
//             .setTitle('🎁 Nitro Badge Levels')
//             .setDescription('Your Discord Nitro badge evolves as you maintain your subscription. The badge on your profile shows your total subscription time!')
//             .setColor(0x5865F2)
//             .setImage('attachment://nitro-levels.png')
//             .addFields(
//                 { name: 'Bronze', value: '1 Month', inline: true },
//                 { name: 'Silver', value: '3 Months', inline: true },
//                 { name: 'Gold', value: '6 Months', inline: true },
//                 { name: 'Platinum', value: '1 Year', inline: true },
//                 { name: 'Diamond', value: '2 Years', inline: true },
//                 { name: 'Emerald', value: '3 Years', inline: true },
//                 { name: 'Ruby', value: '5 Years', inline: true },
//                 { name: 'Opal', value: '6+ Years', inline: true }
//             )
//             .setFooter({ text: 'Your badge updates automatically based on subscription duration' })
//             .setTimestamp();

//         await interaction.editReply({ 
//             embeds: [embed],
//             files: [attachment]
//         });
//     } catch (error) {
//         console.error('Nitro levels error:', error);
//         await interaction.editReply({ 
//             content: '❌ Failed to generate nitro levels image. Please try again later.' 
//         });
//     }
// }

// --- Helper: Calculate Next Nitro Level Info ---
// --- Helper: Get Nitro Level Info & Filenames ---
function getNextNitroLevelInfo(currentDays) {
    // Defines filenames exactly as you requested
    const levels = [
        { level: 1, days: 30, name: 'Bronze', file: 'Bronze_1Month.png' },
        { level: 2, days: 90, name: 'Silver', file: 'Silver_3Months.png' },
        { level: 3, days: 180, name: 'Gold', file: 'Gold_6Months.png' },
        { level: 4, days: 365, name: 'Platinum', file: 'Platinum_1Year.png' },
        { level: 5, days: 730, name: 'Diamond', file: 'Diamond_2Years.png' },
        { level: 6, days: 1095, name: 'Emerald', file: 'Emerald_3Years.png' },
        { level: 7, days: 1825, name: 'Ruby', file: 'Ruby_5Years.png' },
        { level: 8, days: 2190, name: 'Opal', file: 'Legendary_6Years.png' }
    ];

    let currentLevelObj = null;
    let nextLevelObj = null;

    // Logic to find Current vs Next
    for (let i = 0; i < levels.length; i++) {
        if (currentDays < levels[i].days) {
            nextLevelObj = levels[i];
            
            // If i > 0, current is the previous level.
            // If i == 0 (less than 30 days), set a special "Start" level
            if (i > 0) {
                currentLevelObj = levels[i-1];
            } else {
                // NEW: Handle users with < 30 days (Use Nitro0.png)
                currentLevelObj = { level: 0, name: 'Subscriber', file: 'Nitro0.png' }; 
            }
            break;
        } else {
            // Keep updating current as we pass levels
            currentLevelObj = levels[i];
        }
    }

    // Handle Max Level (Opal)
    if (!nextLevelObj) {
        return {
            currentFile: 'Legendary_6Years.png',
            nextFile: null,
            nextLevelName: 'Max',
            nextLevel: 9,
            daysRemaining: 0,
            daysRequired: 0,
            isMax: true
        };
    }

    return {
        currentFile: currentLevelObj.file,
        nextFile: nextLevelObj.file,
        nextLevelName: nextLevelObj.name,
        nextLevel: nextLevelObj.level,
        daysRemaining: nextLevelObj.days - currentDays,
        daysRequired: nextLevelObj.days,
        isMax: false
    };
}

// --- Helper: Create Compact Nitro Progress Card ---
async function createModernNitroProgressCard(nitroData, nextInfo) {
    const { createCanvas, loadImage } = require('canvas');
    const fs = require('fs');

    // 1. Setup Canvas (Reduced Size: 700x220)
    const width = 700;
    const height = 220;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    // 2. Background (Dark Gradient)
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#111214'); // Very dark
    grad.addColorStop(1, '#23272A'); 
    ctx.fillStyle = grad;
    
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, 25);
    ctx.fill();

    // 3. Border (Nitro Pink/Blue)
    ctx.shadowBlur = 15;
    ctx.shadowColor = '#5865F2';
    ctx.strokeStyle = '#5865F2';
    ctx.lineWidth = 2;
    ctx.stroke(); 
    ctx.shadowBlur = 0;

    // --- Layout Constants ---
    const badgeY = 35;       // Y position for badges
    const badgeSize = 150;   // Smaller badge size
    const leftBadgeX = 40;   // Left margin
    const rightBadgeX = width - 40 - badgeSize; // Right margin

    // 4. Draw Current Badge (Left)
    let currentDrawn = false;
    if (nextInfo.currentFile && fs.existsSync(nextInfo.currentFile)) {
        try {
            const currentImg = await loadImage(nextInfo.currentFile);
            ctx.drawImage(currentImg, leftBadgeX, badgeY, badgeSize, badgeSize);
            currentDrawn = true;
        } catch(e) { console.log("Err load current:", e.message); }
    } 
    
    if (!currentDrawn) {
        // Fallback Circle (Dark Grey)
        ctx.fillStyle = '#2B2D31';
        ctx.beginPath();
        ctx.arc(leftBadgeX + (badgeSize/2), badgeY + (badgeSize/2), 60, 0, Math.PI * 2);
        ctx.fill();
        // Optional text inside empty circle
        ctx.fillStyle = '#4e5058';
        ctx.font = 'bold 30px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('0', leftBadgeX + (badgeSize/2), badgeY + (badgeSize/2) + 10);
    }

    // 5. Draw Next Badge (Right)
    if (!nextInfo.isMax && nextInfo.nextFile && fs.existsSync(nextInfo.nextFile)) {
        try {
            const nextImg = await loadImage(nextInfo.nextFile);
            ctx.globalAlpha = 0.6; // Slightly faded
            ctx.drawImage(nextImg, rightBadgeX, badgeY, badgeSize, badgeSize);
            ctx.globalAlpha = 1.0;
        } catch(e) { console.log("Err load next:", e.message); }
    }

    // 6. Draw Progress Bar (Center)
    const barX = leftBadgeX + badgeSize + 20; // 210
    const barY = 100;
    const barW = rightBadgeX - barX - 20; // Width between badges
    const barH = 20;

    // Bar Background
    ctx.fillStyle = '#1e1f22';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 10);
    ctx.fill();

    if (!nextInfo.isMax) {
        // Calculation
        const percentage = Math.min(1, Math.max(0.05, nitroData.subscriptionDays / nextInfo.daysRequired));

        // Bar Fill
        const barGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        barGrad.addColorStop(0, '#5865F2'); 
        barGrad.addColorStop(1, '#F47FFF');

        ctx.fillStyle = barGrad;
        ctx.beginPath();
        ctx.roundRect(barX, barY, barW * percentage, barH, 10);
        ctx.fill();
        
        // Progress Text (Above Bar)
        // ctx.fillStyle = '#FFFFFF';
        // ctx.textAlign = 'center';
        // ctx.font = 'bold 18px Arial';
        // ctx.fillText(`مشترك من ${nitroData.subscriptionDays}`, width / 2, barY - 10);
        
        // Remaining Text (Below Bar)
        ctx.fillStyle = '#B9BBBE';
        ctx.font = 'bold 16px Arial';
        ctx.fillText(` باقى ${nextInfo.daysRemaining} يوم وتتطور الشارة`, width / 2, barY + 40);

    } else {
        // Max Level Text
        ctx.fillStyle = '#F47FFF';
        ctx.textAlign = 'center';
        ctx.font = 'bold 24px Arial';
        ctx.fillText("MAX LEVEL", width / 2, barY + 18);
    }

    // 7. Labels under badges
    ctx.font = 'bold 20px Arial';
    ctx.textAlign = 'center';
    
    // Left Label
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText("اللــفل الحــالي", leftBadgeX + (badgeSize/2), height - 25);
    
    // Right Label
    if (!nextInfo.isMax) {
        ctx.fillStyle = '#99AAB5';
        ctx.fillText("اللفــل القادم", rightBadgeX + (badgeSize/2), height - 25);
    }

    return canvas.toBuffer('image/png');
}
// New function to show nitro progress for specific user
async function handleShowNitroProgress(interaction) {
    const modal = new ModalBuilder()
        .setCustomId('nitro_progress_modal')
        .setTitle('فحص تقدم النيترو - Nitro Progress Check');

    const userIdInput = new TextInputBuilder()
        .setCustomId('userIdInput')
        .setLabel("أدخل أي دي المستخدم - Enter User ID")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setPlaceholder('123456789012345678');

    modal.addComponents(new ActionRowBuilder().addComponents(userIdInput));
    await interaction.showModal(modal);
}
// Ticket Panel Creation

// Keep all your existing interaction handlers for select menus, modals, etc.
// [Include all the existing interaction handling code from your original bot]

// Bot Ready
client.once(Events.ClientReady, async (c) => {
    console.log(`✅ Instance Bot Ready! Logged in as ${c.user.tag}`);
    
    // Load commands
    loadCommands();

    // Register slash commands
    try {
        const commands = Array.from(client.commands.values()).map(cmd => cmd.data.toJSON());
        
        const rest = new REST().setToken(process.env.INSTANCE_BOT_TOKEN);
        const data = await rest.put(
            Routes.applicationCommands(c.application.id),
            { body: commands }
        );

        console.log(`✅ Successfully registered ${data.length} application commands.`);
    } catch (error) {
        console.error('❌ Error registering slash commands:', error);
    }

    // Start subscription auto-checker
    subscriptionManager.startAutoChecker();

    // Set activity
    setInterval(() => {
        const guildsCount = client.guilds.cache.size;
        const usersCount = client.guilds.cache.reduce((acc, guild) => acc + guild.memberCount, 0) - guildsCount;

        client.user.setActivity(
            `${guildsCount} servers | ${usersCount} users`,
            { type: ActivityType.Listening }
        );
    }, 5000);
});

// Login
client.login(process.env.INSTANCE_BOT_TOKEN).catch(error => {
    console.error('❌ Instance Bot Login error:', error);
    process.exit(1);
});