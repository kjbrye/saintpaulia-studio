/**
 * Plants Service
 *
 * All database operations for plants live here.
 * Components never call Supabase directly - they use hooks that call these functions.
 */

import { supabase, requireUserId } from '../api/supabase';
import { deletePlantPhotos } from './storage';

/**
 * Fetch all plants for the current user
 * @param {Object} options - Query options
 * @param {string} options.orderBy - Column to order by (default: 'updated_at')
 * @param {boolean} options.ascending - Sort direction (default: false)
 * @returns {Promise<Array>} Array of plant objects
 */
export async function getPlants({ orderBy = 'updated_at', ascending = false } = {}) {
  const { data, error } = await supabase.from('plants').select('*').order(orderBy, { ascending });

  if (error) throw error;
  return data;
}

/**
 * Fetch a single plant by ID
 * @param {string} id - Plant ID
 * @returns {Promise<Object>} Plant object
 */
export async function getPlantById(id) {
  const { data, error } = await supabase.from('plants').select('*').eq('id', id).single();

  if (error) throw error;
  return data;
}

/**
 * Create a new plant
 * @param {Object} plant - Plant data
 * @returns {Promise<Object>} Created plant object
 */
export async function createPlant(plant) {
  const user_id = await requireUserId();
  const { data, error } = await supabase
    .from('plants')
    .insert({ ...plant, user_id })
    .select()
    .single();

  if (error) throw error;
  return data;
}

/**
 * Update an existing plant
 * @param {string} id - Plant ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object>} Updated plant object
 */
export async function updatePlant(id, updates) {
  const touchesPhotos = 'photo_url' in updates || 'photo_urls' in updates;
  let previous = null;

  if (touchesPhotos) {
    const { data, error } = await supabase
      .from('plants')
      .select('photo_url, photo_urls')
      .eq('id', id)
      .single();
    if (error) throw error;
    previous = data;
  }

  const { data, error } = await supabase
    .from('plants')
    .update(updates)
    .eq('id', id)
    .select()
    .single();

  if (error) throw error;

  if (touchesPhotos) {
    const oldUrls = [previous?.photo_url, ...(previous?.photo_urls || [])].filter(Boolean);
    const newUrls = new Set([data.photo_url, ...(data.photo_urls || [])].filter(Boolean));
    const removedUrls = oldUrls.filter((url) => !newUrls.has(url));

    if (removedUrls.length > 0) {
      try {
        await deletePlantPhotos(removedUrls);
      } catch (err) {
        console.error('Failed to delete replaced plant photo(s) from storage:', err);
      }
    }
  }

  return data;
}

/**
 * Delete a plant and all associated records.
 * Preserves the parent name on any sports, deletes the plant, then cleans up
 * bloom and health logs. Care logs and journal entries cascade in the database.
 * If the plant delete fails, no history has been touched.
 * @param {string} id - Plant ID
 * @returns {Promise<void>}
 */
export async function deletePlant(id) {
  // Gather every photo file this plant owns (plant photos + journal attachments)
  // before the rows referencing them are deleted.
  const [{ data: plant, error: plantFetchError }, { data: entries, error: entriesFetchError }] =
    await Promise.all([
      supabase
        .from('plants')
        .select('cultivar_name, nickname, photo_url, photo_urls')
        .eq('id', id)
        .single(),
      supabase.from('journal_entries').select('photos').eq('plant_id', id),
    ]);
  if (plantFetchError) throw plantFetchError;
  if (entriesFetchError) throw entriesFetchError;

  const photoUrls = [
    plant?.photo_url,
    ...(plant?.photo_urls || []),
    ...(entries || []).flatMap((entry) => entry.photos || []),
  ].filter(Boolean);

  // sports.parent_required needs parent_plant_id or parent_cultivar_name, and
  // deleting the plant nulls parent_plant_id, so record the name first.
  const parentName = plant?.cultivar_name || plant?.nickname || 'Unknown';
  const sportUpdates = await Promise.all([
    supabase
      .from('sports')
      .update({ parent_cultivar_name: parentName })
      .eq('parent_plant_id', id)
      .is('parent_cultivar_name', null),
    supabase
      .from('sports')
      .update({ parent_cultivar_name: parentName })
      .eq('parent_plant_id', id)
      .eq('parent_cultivar_name', ''),
  ]);
  for (const { error } of sportUpdates) {
    if (error) throw error;
  }

  const { error } = await supabase.from('plants').delete().eq('id', id);
  if (error) throw error;

  // care_logs and journal_entries cascade; bloom_log and health_log don't.
  // The plant is already gone, so a cleanup failure is logged, not thrown.
  const cleanup = await Promise.all([
    supabase.from('bloom_log').delete().eq('plant_id', id),
    supabase.from('health_log').delete().eq('plant_id', id),
  ]);
  for (const { error: cleanupError } of cleanup) {
    if (cleanupError) console.error('Failed to clean up deleted plant records:', cleanupError);
  }

  if (photoUrls.length > 0) {
    try {
      await deletePlantPhotos(photoUrls);
    } catch (err) {
      console.error('Failed to delete plant photo(s) from storage:', err);
    }
  }
}
