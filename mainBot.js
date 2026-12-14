// mainBot.js - Only for subscription management
require('dotenv').config();
const {
    Client,
    GatewayIntentBits,
    EmbedBuilder,
    SlashCommandBuilder,
    REST,
    Routes,
    ActivityType,
    ButtonBuilder,
    ActionRowBuilder,
    Events, 
    ButtonStyle
} = require('discord.js');
const mongoose = require('mongoose');

// MongoDB Models
const Subscription = require('./models/Subscription');

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI, {
    useNewUrlParser: true,
    useUnifiedTopology: true,
}).then(() => {
    console.log('✅ Main Bot - Connected to MongoDB');
}).catch(err => {
    console.error('❌ Main Bot - MongoDB connection error:', err);
});

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
    ]
});

client.commands = new Map();

// Subscription Manager
class SubscriptionManager {
    constructor() {
        this.checkInterval = null;
    }

    async addSubscription(userId, durationMonths) {
        const startDate = new Date();
        const endDate = new Date();
        endDate.setMonth(endDate.getMonth() + durationMonths);

        const subscription = await Subscription.findOneAndUpdate(
            { userId },
            {
                userId,
                startDate,
                endDate,
                isActive: true,
                planType: durationMonths >= 12 ? 'yearly' : 'monthly'
            },
            { upsert: true, new: true }
        );

        return subscription;
    }

    async removeSubscription(userId) {
        await Subscription.findOneAndDelete({ userId });
    }

    async checkSubscription(userId) {
        const subscription = await Subscription.findOne({ userId });
        if (!subscription) return false;

        if (new Date() > subscription.endDate) {
            subscription.isActive = false;
            await subscription.save();
            return false;
        }

        return subscription.isActive;
    }

    async getSubscriptionInfo(userId) {
        const subscription = await Subscription.findOne({ userId });
        if (!subscription) return null;

        const isActive = subscription.isActive && new Date() <= subscription.endDate;
        const daysRemaining = Math.ceil((subscription.endDate - new Date()) / (1000 * 60 * 60 * 24));

        return {
            userId: subscription.userId,
            startDate: subscription.startDate,
            endDate: subscription.endDate,
            isActive,
            daysRemaining: isActive ? daysRemaining : 0,
            planType: subscription.planType
        };
    }

    async getAllActiveSubscriptions() {
        return await Subscription.find({
            isActive: true,
            endDate: { $gt: new Date() }
        });
    }

    startAutoChecker() {
        // Check every 30 minutes
        this.checkInterval = setInterval(async () => {
            try {
                const expiredSubscriptions = await Subscription.find({
                    endDate: { $lt: new Date() },
                    isActive: true
                });

                for (const subscription of expiredSubscriptions) {
                    subscription.isActive = false;
                    await subscription.save();
                    console.log(`📝 Subscription expired for user: ${subscription.userId}`);
                }

                if (expiredSubscriptions.length > 0) {
                    console.log(`📝 Deactivated ${expiredSubscriptions.length} expired subscriptions`);
                }
            } catch (error) {
                console.error('Error checking subscriptions:', error);
            }
        }, 30 * 60 * 1000);
    }
}

const subscriptionManager = new SubscriptionManager();

client.on(Events.Error, (error) => {
    console.error('❌ Main Bot Discord client error:', error);
});

// Load Commands
function loadCommands() {
    const commands = [
        {
            data: new SlashCommandBuilder()
                .setName('ping')
                .setDescription('Check bot response'),
            execute: async (interaction) => {
                await interaction.reply({ content: '✅ البوت يعمل ويستجيب!', ephemeral: true });
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('addsubscription')
                .setDescription('Add user subscription')
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to add subscription')
                        .setRequired(true))
                .addIntegerOption(option =>
                    option.setName('months')
                        .setDescription('Subscription duration in months')
                        .setRequired(true)
                        .setMinValue(1)
                        .setMaxValue(36)),
            execute: async (interaction) => {
                await handleAddSubscription(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('removesubscription')
                .setDescription('Remove user subscription')
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to remove subscription')
                        .setRequired(true)),
            execute: async (interaction) => {
                await handleRemoveSubscription(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('subscriptioninfo')
                .setDescription('Get user subscription info')
                .addUserOption(option =>
                    option.setName('user')
                        .setDescription('User to check')
                        .setRequired(false)),
            execute: async (interaction) => {
                await handleSubscriptionInfo(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('dashboard')
                .setDescription('Subscription dashboard'),
            execute: async (interaction) => {
                await handleDashboard(interaction);
            }
        },
        {
            data: new SlashCommandBuilder()
                .setName('subscriptions')
                .setDescription('List all active subscriptions'),
            execute: async (interaction) => {
                await handleSubscriptionsList(interaction);
            }
        }
    ];

    commands.forEach(command => {
        client.commands.set(command.data.name, command);
    });
}

// Command Handlers
async function handleAddSubscription(interaction) {
    // Check if user has admin permissions
    if (!interaction.member.permissions.has('ADMINISTRATOR')) {
        await interaction.reply({ 
            content: '❌ You need administrator permissions to use this command.', 
            ephemeral: true 
        });
        return;
    }

    await interaction.deferReply({ ephemeral: true });

    const user = interaction.options.getUser('user');
    const months = interaction.options.getInteger('months');

    try {
        const subscription = await subscriptionManager.addSubscription(user.id, months);
        
        const embed = new EmbedBuilder()
            .setTitle('✅ Subscription Added')
            .setColor(0x00FF00)
            .addFields(
                { name: 'User', value: `${user.tag} (${user.id})`, inline: true },
                { name: 'Duration', value: `${months} months`, inline: true },
                { name: 'End Date', value: `<t:${Math.floor(subscription.endDate.getTime() / 1000)}:R>`, inline: true }
            )
            .setTimestamp();

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Add subscription error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to add subscription' 
        });
    }
}

async function handleRemoveSubscription(interaction) {
    if (!interaction.member.permissions.has('ADMINISTRATOR')) {
        await interaction.reply({ 
            content: '❌ You need administrator permissions to use this command.', 
            ephemeral: true 
        });
        return;
    }

    await interaction.deferReply({ ephemeral: true });

    const user = interaction.options.getUser('user');

    try {
        await subscriptionManager.removeSubscription(user.id);
        
        const embed = new EmbedBuilder()
            .setTitle('✅ Subscription Removed')
            .setColor(0x00FF00)
            .setDescription(`Subscription for ${user.tag} has been removed.`)
            .setTimestamp();

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Remove subscription error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to remove subscription' 
        });
    }
}

async function handleSubscriptionInfo(interaction) {
    await interaction.deferReply({ ephemeral: true });

    const targetUser = interaction.options.getUser('user') || interaction.user;

    try {
        const subscription = await subscriptionManager.getSubscriptionInfo(targetUser.id);
        
        const embed = new EmbedBuilder()
            .setTitle('📊 Subscription Info')
            .setColor(0x5865F2)
            .setTimestamp();

        if (subscription && subscription.isActive) {
            embed.setDescription(`**Status:** ✅ Active`)
                .addFields(
                    { name: 'User', value: `<@${targetUser.id}>`, inline: true },
                    { name: 'Start Date', value: `<t:${Math.floor(subscription.startDate.getTime() / 1000)}:D>`, inline: true },
                    { name: 'End Date', value: `<t:${Math.floor(subscription.endDate.getTime() / 1000)}:D>`, inline: true },
                    { name: 'Days Remaining', value: `${subscription.daysRemaining} days`, inline: true },
                    { name: 'Plan Type', value: subscription.planType, inline: true }
                );
        } else {
            embed.setDescription(`**Status:** ❌ Inactive\n\nUser <@${targetUser.id}> doesn't have an active subscription.`)
                .setColor(0xFF0000);
        }

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Subscription info error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to get subscription info' 
        });
    }
}

async function handleDashboard(interaction) {
    await interaction.deferReply({ ephemeral: false });

    const subscription = await subscriptionManager.getSubscriptionInfo(interaction.user.id);
    
    const embed = new EmbedBuilder()
        .setTitle('📊 Subscription Dashboard')
        .setColor(0x5865F2)
        .setTimestamp();

    if (subscription && subscription.isActive) {
        embed.setDescription(`**Subscription Status:** ✅ Active`)
            .addFields(
                { name: 'Start Date', value: `<t:${Math.floor(subscription.startDate.getTime() / 1000)}:D>`, inline: true },
                { name: 'End Date', value: `<t:${Math.floor(subscription.endDate.getTime() / 1000)}:D>`, inline: true },
                { name: 'Days Remaining', value: `${subscription.daysRemaining} days`, inline: true },
                { name: 'Plan Type', value: subscription.planType, inline: true }
            );
    } else {
        embed.setDescription('**Subscription Status:** ❌ Inactive\n\nTo purchase a subscription, please contact administration.')
            .setColor(0xFF0000);
    }

    const buttons = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId('refresh_dashboard')
            .setLabel('Refresh')
            .setStyle(ButtonStyle.Primary)
            .setEmoji('🔄'),
        new ButtonBuilder()
            .setCustomId('buy_subscription')
            .setLabel('Buy Subscription')
            .setStyle(ButtonStyle.Success)
            .setEmoji('💳')
    );

    await interaction.editReply({ 
        embeds: [embed], 
        components: [buttons] 
    });
}

async function handleSubscriptionsList(interaction) {
    if (!interaction.member.permissions.has('ADMINISTRATOR')) {
        await interaction.reply({ 
            content: '❌ You need administrator permissions to use this command.', 
            ephemeral: true 
        });
        return;
    }

    await interaction.deferReply({ ephemeral: true });

    try {
        const subscriptions = await subscriptionManager.getAllActiveSubscriptions();
        
        const embed = new EmbedBuilder()
            .setTitle('📋 Active Subscriptions')
            .setColor(0x5865F2)
            .setTimestamp();

        if (subscriptions.length === 0) {
            embed.setDescription('No active subscriptions found.');
        } else {
            embed.setDescription(`**Total Active Subscriptions:** ${subscriptions.length}`);
            
            subscriptions.forEach((sub, index) => {
                const daysRemaining = Math.ceil((sub.endDate - new Date()) / (1000 * 60 * 60 * 24));
                embed.addFields({
                    name: `User ${index + 1}`,
                    value: `<@${sub.userId}>\nEnds: <t:${Math.floor(sub.endDate.getTime() / 1000)}:R>\nDays Left: ${daysRemaining}`,
                    inline: true
                });
            });
        }

        await interaction.editReply({ embeds: [embed] });
    } catch (error) {
        console.error('Subscriptions list error:', error);
        await interaction.editReply({ 
            content: '❌ Failed to get subscriptions list' 
        });
    }
}

// Message Create Handler for mention commands
client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) return;
    if (!message.mentions.has(client.user)) return;

    const args = message.content
        .replace(/<@!?(\d+)>/g, '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    const command = args[0]?.toLowerCase();

    if (command === 'ping') {
        await message.reply('✅ البوت يعمل ويستجيب!');
    } else if (command === 'dashboard') {
        const subscription = await subscriptionManager.getSubscriptionInfo(message.author.id);
        
        const embed = new EmbedBuilder()
            .setTitle('📊 Subscription Dashboard')
            .setColor(0x5865F2)
            .setTimestamp();

        if (subscription && subscription.isActive) {
            embed.setDescription(`**Subscription Status:** ✅ Active`)
                .addFields(
                    { name: 'Start Date', value: `<t:${Math.floor(subscription.startDate.getTime() / 1000)}:D>`, inline: true },
                    { name: 'End Date', value: `<t:${Math.floor(subscription.endDate.getTime() / 1000)}:D>`, inline: true },
                    { name: 'Days Remaining', value: `${subscription.daysRemaining} days`, inline: true },
                    { name: 'Plan Type', value: subscription.planType, inline: true }
                );
        } else {
            embed.setDescription('**Subscription Status:** ❌ Inactive\n\nTo purchase a subscription, please contact administration.')
                .setColor(0xFF0000);
        }

        await message.reply({ embeds: [embed] });
    }
});

// Button Interactions
// Main Interaction Handler
client.on(Events.InteractionCreate, async (interaction) => {
    if (interaction.isStringSelectMenu()) {
        await handleSelectMenu(interaction);
    }

    if (interaction.isModalSubmit()) {
        // Handle download and image modals
        if (interaction.customId === 'download_video' || interaction.customId === 'download_audio' ||
            interaction.customId === 'profile_modal' || interaction.customId === 'crop_modal' ||
            interaction.customId === 'grayscale_modal' || interaction.customId === 'blur_modal' ||
            interaction.customId === 'remove_bg_modal') {
            await handleModalSubmit(interaction);
        }
        // Handle search modals
        else if (interaction.customId.includes('search_') || interaction.customId.includes('_modal')) {
            await handleSearchModalSubmit(interaction);
        }
    }

    if (interaction.isButton()) {
        // Handle button interactions
        if (interaction.customId === 'refresh_dashboard') {
            await handleDashboard(interaction);
        } else if (interaction.customId === 'buy_subscription') {
            await interaction.reply({ 
                content: '📞 للشراء يرجى التواصل مع الإدارة', 
                ephemeral: true 
            });
        } else if (interaction.channel.name.startsWith('ticket-')) {
            await handleTicketButton(interaction);
        }
    }
});

// Slash Command Handler
client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) return;

    const command = client.commands.get(interaction.commandName);

    if (!command) {
        console.error(`No command matching ${interaction.commandName} was found.`);
        return;
    }

    try {
        await command.execute(interaction);
    } catch (error) {
        console.error(`Main bot command error [${interaction.commandName}]:`, error);
        const errorMessage = { content: 'There was an error while executing this command!', ephemeral: true };
        try {
            if (interaction.deferred) {
                await interaction.followUp(errorMessage);
            } else if (interaction.replied) {
                await interaction.followUp(errorMessage);
            } else {
                await interaction.reply(errorMessage);
            }
        } catch (responseError) {
            console.error('Failed to respond to Discord interaction:', responseError.code || responseError.message);
        }
    }
});

// Bot Ready
client.once(Events.ClientReady, async (c) => {
    console.log(`✅ Main Bot Ready! Logged in as ${c.user.tag}`);
    
    // Load commands
    loadCommands();

    // Register slash commands
    try {
        const commands = Array.from(client.commands.values()).map(cmd => cmd.data.toJSON());
        
        const rest = new REST().setToken(process.env.MAIN_BOT_TOKEN);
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
    client.user.setActivity('Subscription Management', { type: ActivityType.Watching });
});

// Login
client.login(process.env.MAIN_BOT_TOKEN).catch(error => {
    console.error('❌ Main Bot Login error:', error);
    process.exit(1);
});