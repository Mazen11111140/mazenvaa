require('dotenv').config();
const { REST, Routes, SlashCommandBuilder } = require('discord.js');

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.CLIENT_ID;
const guildId = process.env.GUILD_ID;

if (!token || !clientId || !guildId) {
    console.error('Error: Please set DISCORD_TOKEN, CLIENT_ID, and GUILD_ID in your .env file.');
    process.exit(1);
}

const commands = [
    new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Displays the bot control panel with all functions.'),
].map(command => command.toJSON());

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
    try {
        console.log(`Started refreshing ${commands.length} application (/) command(s).`);

        const data = await rest.put(
            Routes.applicationGuildCommands(clientId, guildId),
            { body: commands },
        );

        console.log(`Successfully reloaded ${data.length} application (/) command(s).`);
    } catch (error) {
        console.error(error);
    }
})();
