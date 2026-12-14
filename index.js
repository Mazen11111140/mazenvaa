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
    ButtonBuilder
} = require('discord.js');
const sharp = require('sharp');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const FormData = require('form-data');
const ytdl = require('ytdl-core');
const { MongoClient, ServerApiVersion } = require('mongodb');

const REMOVE_BG_API_KEY = 'e3AorZaswBJQFk6aqktHdSWa';
const REMOVE_BG_API_URL = 'https://api.remove.bg/v1.0/removebg';

const mongoClient = new MongoClient(
    process.env.MONGODB_URI,
    {
        serverApi: {
            version: ServerApiVersion.v1,
            strict: true,
            deprecationErrors: true,
        },
    }
);

const token = process.env.DISCORD_TOKEN;
if (!token) {
    console.error("Error: DISCORD_TOKEN is not set in the .env file.");
    process.exit(1);
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
    ]
});


const downloadQueue = [];
const MAX_CONCURRENT_DOWNLOADS = 2;
let activeDownloads = 0;


client.commands = new Map();


async function downloadMedia(downloadItem) {
    const { url, type, user, interaction } = downloadItem;
    
    try {
  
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

// Method 1: Using ytdl-core with direct streaming
async function downloadWithYtdlCore(url, type, user, interaction) {
    if (!ytdl.validateURL(url)) {
        throw new Error('Invalid YouTube URL');
    }

    const videoID = ytdl.getURLVideoID(url);
    
    try {
     
        const videoInfo = await ytdl.getInfo(url);
        const videoDetails = videoInfo.videoDetails;

 
        const duration = parseInt(videoDetails.lengthSeconds);
        if (duration > 600) { // 10 minutes limit
            throw new Error('Video is too long (over 10 minutes). Please try a shorter video.');
        }

        // For small files, try direct download
        if (type === 'download_audio') {
            await downloadAudioDirect(url, videoDetails, user, interaction);
        } else {
            await downloadVideoDirect(url, videoDetails, user, interaction);
        }

    } catch (error) {
        throw new Error(`Download failed: ${error.message}`);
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
                
                // Check file size during download
                if (totalSize > 25 * 1024 * 1024) { // 25MB limit
                    audioStream.destroy();
                    reject(new Error('File too large (over 25MB). Please try a shorter video.'));
                }
            });

            audioStream.on('end', async () => {
                try {
                    const audioBuffer = Buffer.concat(chunks);
                    
                    // Create a safe filename
                    const safeTitle = videoDetails.title.replace(/[^\w\s]/gi, '').substring(0, 50);
                    const filename = `${safeTitle}.mp3`;
                    
                    const attachment = new AttachmentBuilder(audioBuffer, { name: filename });
                    
                    if (interaction) {
                        await interaction.followUp({ 
                            content: `✅ Here's your audio:`,
                            files: [attachment],
                            ephemeral: true
                        });
                    } else {
                        await user.send({ 
                            content: `✅ Here's your audio:`,
                            files: [attachment]
                        });
                    }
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
                
                // Check file size during download
                if (totalSize > 24 * 1024 * 1024) { // 24MB limit (slightly lower for safety)
                    videoStream.destroy();
                    reject(new Error('Video too large (over 25MB). Please try a shorter video or use audio only.'));
                }
            });

            videoStream.on('end', async () => {
                try {
                    const videoBuffer = Buffer.concat(chunks);
                    
                    // Create a safe filename
                    const safeTitle = videoDetails.title.replace(/[^\w\s]/gi, '').substring(0, 50);
                    const filename = `${safeTitle}.mp4`;
                    
                    const attachment = new AttachmentBuilder(videoBuffer, { name: filename });
                    
                    if (interaction) {
                        await interaction.followUp({ 
                            content: `✅ Here's your video (lower quality to fit under 25MB):`,
                            files: [attachment],
                            ephemeral: true
                        });
                    } else {
                        await user.send({ 
                            content: `✅ Here's your video (lower quality to fit under 25MB):`,
                            files: [attachment]
                        });
                    }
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

// Method 2: External service fallback
async function downloadWithExternalService(url, type, user, interaction) {
    // Use online conversion services as fallback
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

These services can handle larger files and different video types.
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

// Process download queue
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
async function downloadImageFromUrl(imageUrl) {
    try {
        const response = await axios.get(imageUrl, {
            responseType: 'arraybuffer',
            timeout: 30000
        });
        return Buffer.from(response.data);
    } catch (error) {
        throw new Error('Failed to download image from URL. Please check the URL and try again.');
    }
}

// Get user by ID
async function getUserById(userId) {
    try {
        return await client.users.fetch(userId, { 
            force: true,
            cache: true 
        });
    } catch (error) {
        throw new Error('User not found. Please check the user ID.');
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

            default:
                throw new Error('Unknown image processing type');
        }

        const fileName = selectedValue === 'edit_remove_bg' ? 'no-background.png' : `${selectedValue.replace('edit_', '')}-processed.png`;
        return new AttachmentBuilder(processedImage, { name: fileName });

    } catch (error) {
        throw new Error(`Image processing failed: ${error.message}`);
    }
}

// Search functions
async function searchMembers(guild, query) {
    const members = await guild.members.search({ query, limit: 10 });
    return members;
}

async function getMutualServers(client, userId) {
    const mutualGuilds = [];
    for (const guild of client.guilds.cache.values()) {
        try {
            await guild.members.fetch(userId);
            mutualGuilds.push(guild);
        } catch (e) {
            
        }
    }
    return mutualGuilds;
}

async function getUserLastMessages(channel, userId, limit = 5) {
    const messages = await channel.messages.fetch({ limit: 100 });
    const userMessages = messages.filter(m => m.author.id === userId).first(limit);
    return userMessages;
}

// Load commands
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
                        .setDescription('YouTube URL to download')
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

                if (!ytdl.validateURL(url)) {
                    await interaction.editReply({ content: '❌ Please provide a valid YouTube URL', ephemeral: true });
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
        {
            data: new SlashCommandBuilder()
                .setName('direct_link')
                .setDescription('Get alternative download methods')
                .addStringOption(option =>
                    option.setName('url')
                        .setDescription('YouTube URL')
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

                try {
                    await downloadWithExternalService(
                        url, 
                        type === 'audio' ? 'download_audio' : 'download_video', 
                        interaction.user, 
                        interaction
                    );
                } catch (error) {
                    await interaction.editReply({ content: `❌ Failed to get download methods: ${error.message}`, ephemeral: true });
                }
            }
        }
    ];

    commands.forEach(command => {
        client.commands.set(command.data.name, command);
    });
}

client.once(Events.ClientReady, async (c) => {
    console.log(`✅ Ready! Logged in as ${c.user.tag}`);
    
    // Load commands
    loadCommands();

    // Register slash commands
    try {
        const commands = Array.from(client.commands.values()).map(cmd => cmd.data.toJSON());
        
        const rest = new REST().setToken(token);
        const data = await rest.put(
            Routes.applicationCommands(c.application.id),
            { body: commands }
        );

        console.log(`✅ Successfully registered ${data.length} application commands.`);
    } catch (error) {
        console.error('❌ Error registering slash commands:', error);
    }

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

// Panel command handler
async function handlePanelCommand(interaction) {
    const embed = new EmbedBuilder()
        .setColor(0x5865F2)
        .setTitle('🤖 Bot Control Panel')
        .setDescription('Please select a category from the menus below to see the available commands.')
        .setTimestamp();

    const downloadMenu = new StringSelectMenuBuilder()
        .setCustomId('download_select')
        .setPlaceholder('Click here to download')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Download Video').setDescription('Download a video').setValue('download_video').setEmoji('▶️'),
            new StringSelectMenuOptionBuilder().setLabel('Download Audio').setDescription('Download audio only').setValue('download_audio').setEmoji('🎵'),
        );

    const editMenu = new StringSelectMenuBuilder()
        .setCustomId('edit_select')
        .setPlaceholder('Click here to edit')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('Profile').setDescription('Show avatar and banner').setValue('edit_profile').setEmoji('🖼️'),
            new StringSelectMenuOptionBuilder().setLabel('Circular Crop').setDescription('Crop image into a circle').setValue('edit_crop').setEmoji('✂️'),
            new StringSelectMenuOptionBuilder().setLabel('Remove Background').setDescription('Remove image background').setValue('edit_remove_bg').setEmoji('🧹'),
            new StringSelectMenuOptionBuilder().setLabel('Grayscale Effect').setDescription('Grayscale an image').setValue('edit_grayscale').setEmoji('🔳'),
            new StringSelectMenuOptionBuilder().setLabel('Blur Effect').setDescription('Blur an image').setValue('edit_blur').setEmoji('🌫️'),
        );

    const searchMenu = new StringSelectMenuBuilder()
        .setCustomId('search_select')
        .setPlaceholder('Click here to search')
        .addOptions(
            new StringSelectMenuOptionBuilder().setLabel('User Info').setDescription('Get user info').setValue('search_user_info').setEmoji('👤'),
            new StringSelectMenuOptionBuilder().setLabel('Find User').setDescription('Find a user in this server').setValue('search_find_user').setEmoji('🔍'),
            new StringSelectMenuOptionBuilder().setLabel("User's Last 5 Messages").setDescription('Find last 5 messages').setValue('search_last_5').setEmoji('💬'),
            new StringSelectMenuOptionBuilder().setLabel('Show Mutual Servers').setDescription('Show mutual servers with the bot').setValue('search_mutuals').setEmoji('🌐'),
        );

    // Only /panel command is NOT ephemeral
    await interaction.reply({
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(downloadMenu),
            new ActionRowBuilder().addComponents(editMenu),
            new ActionRowBuilder().addComponents(searchMenu)
        ]
        // No ephemeral: true for panel command
    });
}

// Select menu handler
async function handleSelectMenu(interaction) {
    const selectedValue = interaction.values[0];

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

    // Image editing commands - ALL show modals now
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
            .setRequired(selectedValue !== 'edit_profile') // Profile is optional
            .setPlaceholder(inputPlaceholder);
        
        modal.addComponents(new ActionRowBuilder().addComponents(input));
        await interaction.showModal(modal);
        return;
    }

    // Search functions
    if (selectedValue === 'search_find_user' || selectedValue === 'search_mutuals') {
        const modal = new ModalBuilder()
            .setCustomId(selectedValue)
            .setTitle(selectedValue === 'search_find_user' ? 'Find User' : 'Find Mutual Servers');
        
        const queryInput = new TextInputBuilder()
            .setCustomId('queryInput')
            .setStyle(TextInputStyle.Short)
            .setRequired(true);

        if (selectedValue === 'search_find_user') {
            queryInput.setLabel("Username")
                     .setPlaceholder("Enter username...");
        } else {
            queryInput.setLabel("User ID")
                     .setPlaceholder("Enter user ID...");
        }
        
        modal.addComponents(new ActionRowBuilder().addComponents(queryInput));
        await interaction.showModal(modal);
        return;
    }

    if (selectedValue === 'search_user_info') {
        await interaction.deferReply({ ephemeral: true });
        try {
            const member = interaction.member;
            const user = interaction.user;
            
            const embed = new EmbedBuilder()
                .setTitle(`User Info: ${user.username}`)
                .setColor(member.displayHexColor || 0x5865F2)
                .setThumbnail(user.displayAvatarURL({ size: 512 }))
                .addFields(
                    { name: 'Username', value: user.tag, inline: true },
                    { name: 'ID', value: user.id, inline: true },
                    { name: 'Nickname', value: member.nickname || 'None', inline: true },
                    { name: 'Joined Server', value: `<t:${Math.floor(member.joinedTimestamp / 1000)}:R>`, inline: true },
                    { name: 'Joined Discord', value: `<t:${Math.floor(user.createdTimestamp / 1000)}:R>`, inline: true },
                    { name: 'Roles', value: member.roles.cache.map(r => r.toString()).join(', ').substring(0, 1024) || 'None' }
                )
                .setTimestamp();

            await interaction.editReply({ embeds: [embed], ephemeral: true });
        } catch (error) {
            console.error(error);
            await interaction.editReply({ content: 'Could not fetch user information.', ephemeral: true });
        }
    } else if (selectedValue === 'search_last_5') {
        await interaction.deferReply({ ephemeral: true });
        try {
            const userMessages = await getUserLastMessages(interaction.channel, interaction.user.id, 5);
            
            if (userMessages.length === 0) {
                await interaction.editReply({ content: 'Could not find any recent messages from you in this channel.', ephemeral: true });
                return;
            }
            
            const description = userMessages.map((m, index) => 
                `${index + 1}. ${m.content ? m.content.substring(0, 100) : '[Attachment or Embed]'} - <t:${Math.floor(m.createdTimestamp / 1000)}:R>`
            ).join('\n');
            
            const embed = new EmbedBuilder()
                .setTitle(`Last ${userMessages.length} Messages by ${interaction.user.username}`)
                .setDescription(description)
                .setColor(0x5865F2)
                .setTimestamp();

            await interaction.editReply({ embeds: [embed], ephemeral: true });
        } catch (error) {
            console.error(error);
            await interaction.editReply({ content: 'Could not fetch messages.', ephemeral: true });
        }
    }
}

// Modal submit handler
async function handleModalSubmit(interaction) {
    const { customId } = interaction;
    
    if (customId === 'download_video' || customId === 'download_audio') {
        await interaction.deferReply({ ephemeral: true });
        const url = interaction.fields.getTextInputValue('linkInput');
        
        if (!url || !url.match(/https?:\/\//)) {
            await interaction.editReply({ content: '❌ Please provide a valid URL starting with http:// or https://', ephemeral: true });
            return;
        }

        if (!ytdl.validateURL(url)) {
            await interaction.editReply({ content: '❌ Please provide a valid YouTube URL', ephemeral: true });
            return;
        }

        const downloadItem = {
            url,
            type: customId,
            user: interaction.user,
            interaction
        };

        downloadQueue.push(downloadItem);
        await interaction.editReply({ content: `📥 Your download has been added to the queue. Position: ${downloadQueue.length}. Processing...`, ephemeral: true });
        processDownloadQueue();
    } 
    // Profile modal
    else if (customId === 'profile_modal') {
    await interaction.deferReply({ ephemeral: true });
    const userId = interaction.fields.getTextInputValue('inputValue');
    await handleProfileModal(interaction, userId);
    return;
}
    // Image processing modals
    else if (customId === 'crop_modal' || customId === 'grayscale_modal' || customId === 'blur_modal' || customId === 'remove_bg_modal') {
        await interaction.deferReply({ ephemeral: true });
        const imageUrl = interaction.fields.getTextInputValue('inputValue');
        
        if (!imageUrl || !imageUrl.match(/https?:\/\//)) {
            await interaction.editReply({ content: '❌ Please provide a valid image URL starting with http:// or https://', ephemeral: true });
            return;
        }

        try {
            let selectedValue = '';
            switch (customId) {
                case 'crop_modal':
                    selectedValue = 'edit_crop';
                    break;
                case 'grayscale_modal':
                    selectedValue = 'edit_grayscale';
                    break;
                case 'blur_modal':
                    selectedValue = 'edit_blur';
                    break;
                case 'remove_bg_modal':
                    selectedValue = 'edit_remove_bg';
                    break;
            }

            const attachment = await processImageFromUrl(imageUrl, selectedValue);
            
            let message = '';
            switch (selectedValue) {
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
            console.error('Image processing error:', error);
            await interaction.editReply({ 
                content: `❌ ${error.message || 'Could not process the image. Please try again.'}`,
                ephemeral: true 
            });
        }
    }
    // Search modals
    else if (customId === 'search_find_user') {
        await interaction.deferReply({ ephemeral: true });
        const query = interaction.fields.getTextInputValue('queryInput');
        
        try {
            const members = await searchMembers(interaction.guild, query);

            if (members.size === 0) {
                await interaction.editReply({ content: '❌ No members found with that name.', ephemeral: true });
                return;
            }

            const description = members.map(m => 
                `**${m.user.tag}** (ID: ${m.id}) - Joined: <t:${Math.floor(m.joinedTimestamp / 1000)}:R>`
            ).join('\n');

            const embed = new EmbedBuilder()
                .setTitle(`🔍 Members Found for "${query}"`)
                .setDescription(description)
                .setColor(0x5865F2)
                .setTimestamp();

            await interaction.editReply({ embeds: [embed], ephemeral: true });

        } catch (error) {
            console.error('Search error:', error);
            await interaction.editReply({ content: '❌ An error occurred while searching for members.', ephemeral: true });
        }
    } else if (customId === 'search_mutuals') {
        await interaction.deferReply({ ephemeral: true });
        const userId = interaction.fields.getTextInputValue('queryInput');
        
        if (!userId.match(/^\d+$/)) {
            await interaction.editReply({ content: '❌ Please provide a valid user ID (numbers only).', ephemeral: true });
            return;
        }

        try {
            const mutualGuilds = await getMutualServers(client, userId);

            if (mutualGuilds.length === 0) {
                await interaction.editReply({ content: `❌ No mutual servers found with user ${userId}.`, ephemeral: true });
                return;
            }

            const embed = new EmbedBuilder()
                .setTitle(`🌐 Mutual Servers with User ${userId}`)
                .setDescription(mutualGuilds.map(g => `**${g.name}** (ID: ${g.id})`).join('\n'))
                .setColor(0x5865F2)
                .setFooter({ text: `Found ${mutualGuilds.length} mutual servers` })
                .setTimestamp();

            await interaction.editReply({ embeds: [embed], ephemeral: true });

        } catch (error) {
            console.error('Mutual servers error:', error);
            await interaction.editReply({ content: '❌ An error occurred while searching for mutual servers.', ephemeral: true });
        }
    }
}

// Main interaction handler
client.on(Events.InteractionCreate, async (interaction) => {
    if (interaction.isChatInputCommand()) {
        const command = client.commands.get(interaction.commandName);

        if (!command) {
            console.error(`No command matching ${interaction.commandName} was found.`);
            return;
        }

        try {
            await command.execute(interaction);
        } catch (error) {
            console.error(error);
            const errorMessage = { content: 'There was an error while executing this command!', ephemeral: true };
            
            if (interaction.replied || interaction.deferred) {
                await interaction.followUp(errorMessage);
            } else {
                await interaction.reply(errorMessage);
            }
        }
    }

    if (interaction.isStringSelectMenu()) {
        await handleSelectMenu(interaction);
    }

    if (interaction.isModalSubmit()) {
        await handleModalSubmit(interaction);
    }
});

// Handle errors
client.on(Events.Error, error => {
    console.error('❌ Client error:', error);
});

client.on(Events.Warn, warning => {
    console.warn('⚠️ Client warning:', warning);
});

// Login to Discord
client.login(token).catch(error => {
    console.error('❌ Login error:', error);
    process.exit(1);
});

console.log('🚀 Bot is starting...');