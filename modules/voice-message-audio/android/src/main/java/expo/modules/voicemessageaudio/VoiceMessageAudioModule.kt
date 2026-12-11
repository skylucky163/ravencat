package expo.modules.voicemessageaudio

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.net.Uri
import android.util.Base64
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import kotlin.math.max

private class VoiceMessageAudioException(message: String) : CodedException(message)

private class RecordingSession(
  val id: String,
  val recorder: AudioRecord,
  val source: File,
  val sampleRate: Int
) {
  @Volatile var running = true
  lateinit var thread: Thread
  var recordedBytes = 0L
  var failure: Exception? = null
}

class VoiceMessageAudioModule : Module() {
  private var recordingSession: RecordingSession? = null

  private var player: MediaPlayer? = null
  private var playbackId: String? = null
  private var playbackProgressThread: Thread? = null

  override fun definition() = ModuleDefinition {
    Name("VoiceMessageAudio")
    Events(
      "onRecordingChunk", "onPlaybackStarted",
      "onPlaybackProgress", "onPlaybackEnded", "onPlaybackError"
    )

    AsyncFunction("startRecording") { options: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val sessionId = options["sessionId"] as? String
        ?: throw VoiceMessageAudioException("Recording session id is required")
      val sampleRate = (options["sampleRate"] as? Number)?.toInt() ?: 16_000
      val chunkDurationMs = (options["chunkDurationMs"] as? Number)?.toInt() ?: 200
      startRecording(context, sessionId, sampleRate, chunkDurationMs)
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("stopRecording") { sessionId: String -> stopRecording(sessionId, false) }
      .runOnQueue(Queues.DEFAULT)

    AsyncFunction("cancelRecording") { sessionId: String ->
      stopRecording(sessionId, true)
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("play") { options: Map<String, Any?> ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val id = options["playbackId"] as? String
        ?: throw VoiceMessageAudioException("Playback id is required")
      val uri = options["uri"] as? String
        ?: throw VoiceMessageAudioException("Audio uri is required")
      play(context, id, uri)
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("pause") { id: String ->
      requirePlayback(id).pause()
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("resume") { id: String ->
      val activePlayer = requirePlayback(id)
      activePlayer.start()
      emitPlayback("onPlaybackStarted", id, activePlayer)
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("stopPlayback") { id: String ->
      if (playbackId == id) releasePlayer()
      null
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("readMetadata") { uri: String ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val retriever = MediaMetadataRetriever()
      try {
        retriever.setDataSource(context, Uri.parse(uri))
        val duration = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
          ?: throw VoiceMessageAudioException("Audio duration is unavailable")
        mapOf("durationMs" to duration)
      } finally {
        retriever.release()
      }
    }.runOnQueue(Queues.DEFAULT)

    AsyncFunction("clearVoiceMessageAudioForFactoryReset") {
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      // 录音/播放都由本 module 持有；先终止 producer/consumer，再删除专属 cache，
      // 避免 reset 与仍在写入的 PCM 文件竞态，也不触碰其他 cache 或外部 URI。
      recordingSession?.let { stopRecording(it.id, true) }
      releasePlayer()
      File(context.cacheDir, "voice-message").deleteRecursively()
      null
    }.runOnQueue(Queues.DEFAULT)

    OnDestroy {
      recordingSession?.let { runCatching { stopRecording(it.id, true) } }
      releasePlayer()
    }
  }

  private fun startRecording(context: Context, sessionId: String, sampleRate: Int, chunkDurationMs: Int) {
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      throw VoiceMessageAudioException("Microphone permission is required")
    }
    if (recordingSession != null) throw VoiceMessageAudioException("A voice recording is already active")

    val minBuffer = AudioRecord.getMinBufferSize(
      sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT
    )
    if (minBuffer <= 0) throw VoiceMessageAudioException("Unable to initialize AudioRecord")
    val chunkSize = max(sampleRate * 2 * chunkDurationMs / 1000, minBuffer / 2)
    val newRecorder = AudioRecord(
      MediaRecorder.AudioSource.MIC,
      sampleRate,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      max(minBuffer * 2, chunkSize * 2)
    )
    if (newRecorder.state != AudioRecord.STATE_INITIALIZED) {
      newRecorder.release()
      throw VoiceMessageAudioException("Android AudioRecord is not initialized")
    }

    val directory = File(context.cacheDir, "voice-message").apply { mkdirs() }
    val target = File(directory, "$sessionId.pcm")
    target.delete()
    val output = FileOutputStream(target)
    try {
      newRecorder.startRecording()
    } catch (error: Exception) {
      output.close()
      target.delete()
      newRecorder.release()
      throw VoiceMessageAudioException(error.message ?: "Unable to start voice recording")
    }

    val session = RecordingSession(sessionId, newRecorder, target, sampleRate)
    session.thread = Thread {
      val buffer = ByteArray(chunkSize)
      var chunkIndex = 0
      try {
        output.use {
          while (session.running) {
            val read = newRecorder.read(buffer, 0, buffer.size)
            // 主动停止可唤醒阻塞读取并返回 0；负数仍表示真实的采集错误。
            if (read == 0 && !session.running) break
            if (read <= 0) throw VoiceMessageAudioException("Android AudioRecord read failed: $read")
            output.write(buffer, 0, read)
            session.recordedBytes += read
            sendEvent("onRecordingChunk", mapOf(
              "sessionId" to sessionId,
              "base64" to Base64.encodeToString(buffer, 0, read, Base64.NO_WRAP),
              "sampleRate" to sampleRate,
              "channels" to 1,
              "bytesPerSample" to 2,
              "chunkIndex" to chunkIndex++
            ))
          }
        }
      } catch (error: Exception) {
        session.failure = error
      }
    }.apply { name = "VoiceMessageRecorder"; isDaemon = true }
    recordingSession = session
    session.thread.start()
  }

  private fun stopRecording(sessionId: String, cancel: Boolean): Map<String, Any?>? {
    val session = recordingSession
    if (session?.id != sessionId) throw VoiceMessageAudioException("Recording session is not active")
    val source = session.source

    try {
      session.running = false
      val stopFailure = runCatching { session.recorder.stop() }.exceptionOrNull()
      try {
        session.thread.join(1_000)
      } finally {
        recordingSession = null
        session.recorder.release()
      }
      if (cancel) return null

      // 录音线程退出后才能读取采集结果。以同一次停止调用交付文件或错误，避免跨桥事件与返回值竞态。
      if (session.thread.isAlive) throw VoiceMessageAudioException("Voice recording did not stop")
      (session.failure ?: stopFailure)?.let {
        throw VoiceMessageAudioException(it.message ?: "Voice recording failed")
      }

      val wavFile = File(source.parentFile, "$sessionId.wav")
      try {
        writeWav(source, wavFile, session.sampleRate, session.recordedBytes)
      } catch (error: Exception) {
        throw VoiceMessageAudioException(error.message ?: "Unable to finalize voice recording")
      }
      return mapOf(
        "sessionId" to sessionId,
        "uri" to Uri.fromFile(wavFile).toString(),
        "mimeType" to "audio/wav",
        "durationMs" to session.recordedBytes * 1_000L / (session.sampleRate * 2L)
      )
    } finally {
      source.delete()
    }
  }

  private fun writeWav(source: File, target: File, sampleRate: Int, dataSize: Long) {
    try {
      FileOutputStream(target).use { output ->
        val byteRate = sampleRate * 2
        output.write("RIFF".toByteArray())
        writeIntLE(output, 36 + dataSize.toInt())
        output.write("WAVEfmt ".toByteArray())
        writeIntLE(output, 16)
        writeShortLE(output, 1)
        writeShortLE(output, 1)
        writeIntLE(output, sampleRate)
        writeIntLE(output, byteRate)
        writeShortLE(output, 2)
        writeShortLE(output, 16)
        output.write("data".toByteArray())
        writeIntLE(output, dataSize.toInt())
        FileInputStream(source).use { it.copyTo(output) }
      }
    } catch (error: Exception) {
      // 只有本方法创建的 target 才允许删除，避免误删调用方已接管的文件。
      target.delete()
      throw error
    }
  }

  private fun writeIntLE(output: FileOutputStream, value: Int) {
    output.write(byteArrayOf(value.toByte(), (value shr 8).toByte(), (value shr 16).toByte(), (value shr 24).toByte()))
  }

  private fun writeShortLE(output: FileOutputStream, value: Int) {
    output.write(byteArrayOf(value.toByte(), (value shr 8).toByte()))
  }

  private fun play(context: Context, id: String, uri: String) {
    releasePlayer()
    val newPlayer = MediaPlayer()
    player = newPlayer
    playbackId = id
    newPlayer.setAudioAttributes(AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build())
    newPlayer.setOnCompletionListener {
      emitPlayback("onPlaybackEnded", id, newPlayer)
      releasePlayer()
    }
    newPlayer.setOnErrorListener { _, what, extra ->
      val duration = runCatching { newPlayer.duration }.getOrDefault(0)
      val position = runCatching { newPlayer.currentPosition }.getOrDefault(0)
      sendEvent("onPlaybackError", mapOf(
        "playbackId" to id, "positionMs" to position, "durationMs" to duration,
        "message" to "Android MediaPlayer error: what=$what extra=$extra"
      ))
      releasePlayer()
      true
    }
    try {
      newPlayer.setDataSource(context, Uri.parse(uri))
      newPlayer.prepare()
      newPlayer.start()
    } catch (error: Exception) {
      releasePlayer()
      throw VoiceMessageAudioException(error.message ?: "Unable to start voice playback")
    }
    emitPlayback("onPlaybackStarted", id, newPlayer)
    playbackProgressThread = Thread {
      try {
        while (playbackId == id) {
          Thread.sleep(200)
          if (playbackId == id && newPlayer.isPlaying) {
            emitPlayback("onPlaybackProgress", id, newPlayer)
          }
        }
      } catch (_: InterruptedException) {
        // stop/release 通过中断结束进度线程。
      }
    }.apply { name = "VoiceMessagePlaybackProgress"; isDaemon = true; start() }
  }

  private fun requirePlayback(id: String): MediaPlayer {
    if (playbackId != id) throw VoiceMessageAudioException("Playback session is not active")
    return player ?: throw VoiceMessageAudioException("Playback session is unavailable")
  }

  private fun emitPlayback(event: String, id: String, activePlayer: MediaPlayer) {
    sendEvent(event, mapOf(
      "playbackId" to id,
      "positionMs" to runCatching { activePlayer.currentPosition }.getOrDefault(0),
      "durationMs" to runCatching { activePlayer.duration }.getOrDefault(0)
    ))
  }

  private fun releasePlayer() {
    val activePlayer = player
    player = null
    playbackId = null
    playbackProgressThread?.interrupt()
    playbackProgressThread = null
    runCatching { activePlayer?.stop() }
    activePlayer?.release()
  }
}
