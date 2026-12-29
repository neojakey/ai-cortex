#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { noteService } from '../services/noteService.js';
import { searchService } from '../services/searchService.js';
import { projectService } from '../services/projectService.js';
import { slugify } from '../services/parser.js';

const server = new Server(
  {
    name: 'ai-cortex-mcp',
    version: '1.0.0'
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

// Define tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'ai_cortex_search',
        description: 'Search AI-Cortex notes using fast MySQL full-text and tag matching.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'The search query or keywords to look for'
            },
            project: {
              type: 'string',
              description: 'Optional project name or slug to scope the search to (see ai_cortex_list_projects)'
            },
            limit: {
              type: 'number',
              description: 'Maximum number of results to return (default: 10)'
            }
          },
          required: ['query']
        }
      },
      {
        name: 'ai_cortex_read_note',
        description: 'Read the full content, backlinks, tags, and properties of a note by title, slug, or ID. The result includes `revision`; pass it as `expectedRevision` when updating so you never overwrite someone else\'s newer edit.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrTitle: {
              type: 'string',
              description: 'The note ID, title, or slug'
            }
          },
          required: ['idOrTitle']
        }
      },
      {
        name: 'ai_cortex_create_note',
        description: 'Create a new note in AI-Cortex with automatic wikilink and hashtag parsing.',
        inputSchema: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              description: 'The title of the note'
            },
            content: {
              type: 'string',
              description: 'The markdown content of the note (can contain [[links]]). Every #word in it also becomes a tag, so avoid stray #words (colour codes, numbers) and don\'t add a line of #tags just to label the note.'
            },
            status: {
              type: 'string',
              enum: ['active', 'archived', 'trash'],
              description: 'Note status (default: active)'
            },
            dueDate: {
              type: 'string',
              description: 'Optional due date in YYYY-MM-DD format'
            },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional. Use at most 3, and reuse a tag that already exists rather than inventing a new one: a tag used by only one note is not useful. Do not use the project name as a tag (the project already says it; a tag equal to the note\'s project name is ignored).'
            },
            properties: {
              type: 'object',
              description: 'Optional Notion-style key/value properties'
            },
            project: {
              type: 'string',
              description: 'Optional project name to associate this note with (e.g. "CarbonVerified"). Created automatically if it does not exist yet.'
            }
          },
          required: ['title', 'content']
        }
      },
      {
        name: 'ai_cortex_update_note',
        description: 'Update or append content to an existing note in AI-Cortex. Overwriting content (append not set) requires `expectedRevision` (the `revision` from your last read of the note) and is refused otherwise; a stale revision is refused with REVISION_CONFLICT and you must re-read, merge your change, and retry. Appending never needs it, since concurrent appends all persist. To log in the daily journal use ai_cortex_add_to_section instead: only that tool records the time.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrTitle: {
              type: 'string',
              description: 'The note ID, title, or slug to update'
            },
            content: {
              type: 'string',
              description: 'New markdown content, or content to append'
            },
            append: {
              type: 'boolean',
              description: 'If true, append content to existing content instead of overwriting'
            },
            project: {
              type: 'string',
              description: 'Optional project name to reassign this note to. Created automatically if it does not exist yet.'
            },
            expectedRevision: {
              type: 'integer',
              description: 'The `revision` you got when you last read this note. Required unless append is true: an overwrite without it is refused. A stale value is also refused, with the current revision.'
            }
          },
          required: ['idOrTitle', 'content']
        }
      },
      {
        name: 'ai_cortex_add_to_section',
        description: 'Add text under a heading in a note without sending the whole note: the server inserts it into the current text in one save, so there is nothing to read first, no expectedRevision, and nothing else in the note can change. ' +
          'Use this for logging (e.g. the daily journal: idOrTitle "daily-YYYY-MM-DD", section ["## Worked on with Claude", "### BolsaHotelera"], content "- what was done"). ' +
          'In a daily note the server puts the current time in front of each main bullet ("- 14:32 - what was done"), so do not write a time yourself. The journal is also a record of hours worked: when you begin a piece of work, log "- Started: <short name>", and use the same short name in the bullet you log when it is done. Log each one as it happens, not together at the end. ' +
          'The text goes at the end of that section\'s own text (before any subheading, above a closing tag-only line such as #daily). Missing headings are created. A daily-YYYY-MM-DD note that does not exist yet is created. Returns a short summary, not the note.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrTitle: { type: 'string', description: 'The note ID, title, or slug (e.g. daily-2026-10-08)' },
            section: {
              type: 'array',
              items: { type: 'string' },
              description: 'Heading path from the top, each written as a markdown heading with its level, e.g. ["## Worked on with Claude", "### BolsaHotelera"]. Each must be deeper than the one before.'
            },
            content: { type: 'string', description: 'The markdown to add, e.g. "- Fixed the chart height (cccb80f)". Several lines are fine.' }
          },
          required: ['idOrTitle', 'section', 'content']
        }
      },
      {
        name: 'ai_cortex_read_section',
        description: 'Read one section of a note (its heading, text and subsections) plus the note\'s outline (its list of headings), instead of the whole note.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrTitle: { type: 'string', description: 'The note ID, title, or slug' },
            section: {
              type: 'array',
              items: { type: 'string' },
              description: 'Heading path, e.g. ["## Worked on with Claude", "### BolsaHotelera"]'
            }
          },
          required: ['idOrTitle', 'section']
        }
      },
      {
        name: 'ai_cortex_get_backlinks',
        description: 'Discover all notes in AI-Cortex that link to a specific note or topic.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrTitle: {
              type: 'string',
              description: 'The note title, slug, or ID'
            }
          },
          required: ['idOrTitle']
        }
      },
      {
        name: 'ai_cortex_list_recent',
        description: 'List the most recently updated notes in AI-Cortex.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: {
              type: 'number',
              description: 'Number of notes to return (default: 15)'
            },
            tag: {
              type: 'string',
              description: 'Optional filter by hashtag'
            },
            project: {
              type: 'string',
              description: 'Optional project name or slug to scope the list to (see ai_cortex_list_projects)'
            }
          }
        }
      },
      {
        name: 'ai_cortex_list_projects',
        description: 'List all projects in AI-Cortex, with how many active notes belong to each. Call this before filtering or creating notes by project to see what already exists.',
        inputSchema: {
          type: 'object',
          properties: {}
        }
      },
      {
        name: 'ai_cortex_list_tasks',
        description: 'List action items (- [ ] / - [x]) across all AI-Cortex notes.',
        inputSchema: {
          type: 'object',
          properties: {
            completed: {
              type: 'boolean',
              description: 'Filter by completed (true) or pending (false), or omit for all'
            }
          }
        }
      }
    ]
  };
});

// Tool call handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'ai_cortex_search': {
        const results = await searchService.search(args.query, {
          project: args.project || null,
          limit: args.limit || 10
        });
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(results, null, 2)
            }
          ]
        };
      }

      case 'ai_cortex_read_note': {
        const identifier = String(args.idOrTitle).trim();
        let note = await noteService.getNoteById(identifier);
        if (!note) {
          const slug = slugify(identifier);
          note = await noteService.getNoteBySlug(slug);
        }
        if (!note) {
          return {
            content: [{ type: 'text', text: `Note not found for identifier: "${identifier}"` }],
            isError: true
          };
        }
        // Compact JSON: indentation only costs the reader tokens.
        return {
          content: [{ type: 'text', text: JSON.stringify(note) }]
        };
      }

      case 'ai_cortex_create_note': {
        const newNote = await noteService.createNote({
          title: args.title,
          content: args.content,
          status: args.status || 'active',
          dueDate: args.dueDate || null,
          customTags: args.tags || [],
          properties: args.properties || {},
          project: args.project || null
        });
        return {
          content: [
            {
              type: 'text',
              text: `Note created successfully! ID: ${newNote.id} (slug: ${newNote.slug})\n\n` + JSON.stringify(newNote, null, 2)
            }
          ]
        };
      }

      case 'ai_cortex_update_note': {
        const identifier = String(args.idOrTitle).trim();
        let note = await noteService.getNoteById(identifier);
        if (!note) {
          note = await noteService.getNoteBySlug(slugify(identifier));
        }
        if (!note) {
          return {
            content: [{ type: 'text', text: `Note not found for identifier: "${identifier}"` }],
            isError: true
          };
        }

        // Append is applied by the service under the row lock, so concurrent appends all
        // persist and never need a revision check; an overwrite does, and the service
        // enforces that (requireRevision) rather than us just warning about it.
        const updatePayload = args.append
          ? { appendContent: args.content }
          : { content: args.content, requireRevision: true };
        if (args.project !== undefined) updatePayload.project = args.project;
        const checked = args.expectedRevision !== undefined && args.expectedRevision !== null;
        if (checked) updatePayload.expectedRevision = args.expectedRevision;

        let updated;
        try {
          updated = await noteService.updateNote(note.id, updatePayload);
        } catch (err) {
          if (err.code === 'REVISION_CONFLICT') {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: 'REVISION_CONFLICT',
                    message: `This note changed since you read it (it is now at revision ${err.currentRevision}). ` +
                      'Re-read the note, merge your change into the latest content, and retry with the new revision as expectedRevision.',
                    currentRevision: err.currentRevision
                  }, null, 2)
                }
              ],
              isError: true
            };
          }
          if (err.code === 'EXPECTED_REVISION_REQUIRED') {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: 'EXPECTED_REVISION_REQUIRED',
                    message: 'Overwriting a note requires expectedRevision. Read the note first and pass its ' +
                      '`revision`, or set append: true if you only need to add to it.'
                  }, null, 2)
                }
              ],
              isError: true
            };
          }
          throw err;
        }

        let warning = '';
        if (!checked) {
          console.error(`[mcp] ai_cortex_update_note called without expectedRevision (note ${note.id})`);
          warning = 'WARNING: expectedRevision was not provided, so this write was not checked against concurrent edits. ' +
            'Read the note first and pass its `revision` as expectedRevision.\n\n';
        }
        return {
          content: [
            {
              type: 'text',
              text: `Note updated successfully! (now at revision ${updated.revision})\n\n${warning}` + JSON.stringify(updated, null, 2)
            }
          ]
        };
      }

      case 'ai_cortex_add_to_section':
      case 'ai_cortex_read_section': {
        try {
          const result = name === 'ai_cortex_add_to_section'
            ? await noteService.addToSection(args.idOrTitle, args.section, args.content, { stampTime: true })
            : await noteService.readSection(args.idOrTitle, args.section);
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (err) {
          if (err.code === 'NOT_FOUND' || err.code === 'INVALID_ARGUMENT') {
            return { content: [{ type: 'text', text: JSON.stringify({ error: err.code, message: err.message }) }], isError: true };
          }
          throw err;
        }
      }

      case 'ai_cortex_get_backlinks': {
        const identifier = String(args.idOrTitle).trim();
        let note = await noteService.getNoteById(identifier);
        if (!note) {
          note = await noteService.getNoteBySlug(slugify(identifier));
        }
        if (!note) {
          return {
            content: [{ type: 'text', text: `Note not found: "${identifier}"` }],
            isError: true
          };
        }
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                note: { id: note.id, title: note.title, slug: note.slug },
                backlinksCount: note.backlinks.length,
                backlinks: note.backlinks
              }, null, 2)
            }
          ]
        };
      }

      case 'ai_cortex_list_recent': {
        const notes = await noteService.listNotes({
          limit: args.limit || 15,
          tag: args.tag || null,
          project: args.project || null
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(notes, null, 2) }]
        };
      }

      case 'ai_cortex_list_projects': {
        const projects = await projectService.listProjects();
        return {
          content: [{ type: 'text', text: JSON.stringify(projects, null, 2) }]
        };
      }

      case 'ai_cortex_list_tasks': {
        const tasks = await noteService.getTasks({
          completed: args.completed !== undefined ? args.completed : null
        });
        return {
          content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }]
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Error: ${err.message}` }],
      isError: true
    };
  }
});

// Run server on stdio transport
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('AI-Cortex MCP Server running on stdio');
}

main().catch((err) => {
  console.error('MCP Server error:', err);
  process.exit(1);
});
