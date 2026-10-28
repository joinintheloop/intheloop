import { Command } from 'commander';

const program = new Command()
  .name('inloop')
  .description('Work with Claude in scheduled meetings instead of chat.')
  .version('0.1.0');

program.parseAsync(process.argv);
